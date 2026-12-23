import { AiProviderError } from '@exocortex/ai';
import { isAttachmentImageSource, QUEUE_NAMES, type Settings } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type JobContext, type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { screenAttachment } from '../attachment-screening';
import {
  pictureLanguage,
  PictureUnreadableError,
  writePictureDescription,
} from '../picture-description';
import { type ToolImageDescriber } from '../tool-images';
import { type WorkspaceDecisions } from '../workspace-decisions';

/** After this many refusals a picture stays without a description. */
export const PICTURE_MAX_ATTEMPTS = 3;
/** This many different pictures refused without one described between them: not the pictures. */
const REFUSALS_IN_A_ROW = 3;
const REFUSED_RETRY_MS = 24 * 60 * 60 * 1000;
const OUTAGE_RETRY_MS = 30 * 60 * 1000;

/**
 * Who describes a picture nobody asked about, paid like the reading of a file
 * (`system`, for the picture's workspace); `null` without a vision model or
 * with nobody to pay.
 */
export type PictureDescriberFactory = (
  workspaceId: string,
  correlationId: string,
) => Promise<{ describe: ToolImageDescriber; model: string | null } | null>;

/** Whether this workspace's pictures may go to the vision model for the search. */
export function describesPictures(settings: Settings): boolean {
  return (
    settings['search.describePictures'] &&
    settings['ai.enabled'] &&
    settings['ai.visionEnabled'] &&
    settings['ai.providerOpenrouterAllowed']
  );
}

/**
 * Whether the picture itself may be why no description came. A provider's filter
 * refuses one with a 4xx (one of 38 in the measurement), and asking again and
 * again would change nothing. A key, a limit or an outage says nothing about
 * the picture, so it does not count against it. The same 4xx can also mean a
 * spent key limit or a wrong model name, which only shows when picture after
 * picture gets it; the caller watches for that.
 */
export function isAboutThePicture(error: unknown): boolean {
  if (error instanceof PictureUnreadableError) return true;
  if (!(error instanceof AiProviderError) || error.status === null) return false;
  return [400, 403, 413, 415, 422].includes(error.status);
}

/** A picture in a page, not yet described in a language anybody chose. */
function owedADescription(attachment: {
  isCover: boolean;
  mimeType: string;
  imageDescription: string | null;
  imageDescriptionLanguage: string | null;
}): boolean {
  return (
    !attachment.isCover &&
    isAttachmentImageSource(attachment.mimeType) &&
    (attachment.imageDescription === null || attachment.imageDescriptionLanguage === null)
  );
}

/**
 * Describes one picture for the search (issue #463, ADR-155), screens the
 * words and re-indexes its page.
 *
 * Never throws for the picture or the provider: the row says when to ask
 * again, and the sweep does. A provider that does not answer also pauses this
 * worker's pictures, because they share a lane with the files people wait for.
 */
export function createPictureDescription(dependencies: {
  prisma: PrismaClient;
  storage: ObjectStorage;
  queues: QueueRegistry;
  settings: (workspaceId?: string) => Promise<Settings>;
  decisionsIn: WorkspaceDecisions | null;
  describePicture?: PictureDescriberFactory | null;
}) {
  const { prisma } = dependencies;
  let pausedUntil = 0;
  const refusedInARow = new Set<string>();

  return async (input: {
    attachment: {
      id: string;
      workspaceId: string;
      documentId: string | null;
      isCover: boolean;
      mimeType: string;
      filename: string;
      storageKey: string;
      imageDescription: string | null;
      imageDescriptionLanguage: string | null;
      imageDescribeAttempts: number;
    };
    payload: JobContext<typeof QUEUE_NAMES.attachmentText>['payload'];
    logger: JobContext<typeof QUEUE_NAMES.attachmentText>['logger'];
  }): Promise<void> => {
    const { attachment, payload, logger } = input;
    // Asked again here, because the job may have waited behind an import: the
    // workspace may have changed its mind, a run may have described it.
    if (attachment.documentId === null || !owedADescription(attachment)) return;
    if (!describesPictures(await dependencies.settings(attachment.workspaceId))) return;

    const later = async (ms: number, attempts?: number): Promise<void> => {
      await prisma.attachment.updateMany({
        where: { id: attachment.id },
        data: {
          imageDescribeRetryAt: new Date(Date.now() + ms),
          ...(attempts === undefined ? {} : { imageDescribeAttempts: attempts }),
        },
      });
    };
    if (Date.now() < pausedUntil) {
      await later(OUTAGE_RETRY_MS);
      return;
    }

    let description: string | null;
    try {
      const describer =
        (await dependencies.describePicture?.(attachment.workspaceId, payload.correlationId)) ??
        null;
      if (describer === null) {
        await later(OUTAGE_RETRY_MS);
        return;
      }
      description = await writePictureDescription({
        prisma,
        storage: dependencies.storage,
        describer,
        picture: attachment,
        previous: attachment.imageDescription,
        language: await pictureLanguage(prisma, attachment.workspaceId),
      });
    } catch (error) {
      const mayBeRefused = isAboutThePicture(error);
      const attempts = attachment.imageDescribeAttempts + 1;
      if (mayBeRefused && !(error instanceof PictureUnreadableError)) {
        refusedInARow.add(attachment.id);
      }
      const refused = mayBeRefused && refusedInARow.size < REFUSALS_IN_A_ROW;
      if (refused) {
        await later(REFUSED_RETRY_MS, attempts);
      } else if (mayBeRefused) {
        pausedUntil = Date.now() + OUTAGE_RETRY_MS;
        await later(REFUSED_RETRY_MS);
      } else {
        pausedUntil = Date.now() + OUTAGE_RETRY_MS;
        await later(OUTAGE_RETRY_MS);
      }
      // The status and no more: a provider's refusal may quote the picture.
      logger.info('A picture was not described for the search', {
        attachmentId: attachment.id,
        refused,
        final: refused && attempts >= PICTURE_MAX_ATTEMPTS,
        status: error instanceof AiProviderError ? error.status : null,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return;
    }
    refusedInARow.clear();
    if (description === null) return;

    // Without an answer it stays foreign, which is the safe half (ADR-096).
    await screenAttachment({
      prisma,
      decisions: (await dependencies.decisionsIn?.(attachment.workspaceId)) ?? null,
      attachmentId: attachment.id,
      text: description,
      correlationId: payload.correlationId,
      logger,
    });
    await dependencies.queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: attachment.documentId,
      workspaceId: attachment.workspaceId,
      reason: 'attachment_text',
    });
  };
}
