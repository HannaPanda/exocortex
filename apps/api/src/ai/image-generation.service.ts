import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canDownloadAttachment,
  canEditDocument,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  attachmentDownloadPath,
  type GenerateImageRequest,
  type GenerateImageResponse,
  type ImageGenerationJob,
  imageGenerationResultSchema,
  isAttachmentImageSource,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { currentAiRunId } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { coverPayerLookups, resolveCoverPayer } from '../documents/cover-payer';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

/**
 * How long the request waits for the picture. The worker gives the model at
 * most `IMAGE_MODEL_TIMEOUT_MS` (two minutes); the rest is the upload and the
 * queue.
 */
export const IMAGE_GENERATION_WAIT_MS = 150_000;

/**
 * A picture drawn on request (issue #350, ADR-106): into the chat of the AI
 * run asking, or onto a page.
 *
 * Where it goes and who pays is decided here, where the caller was just
 * authorized. A chat picture needs a run, read from the signed `runId` of the
 * service token and never from the request, because the conversation it lands
 * in is that run's; the run's workspace pays, as for everything else the run
 * spends. A page's picture needs the right to change the page and is paid by
 * the cover's rule (issue #264). The worker draws, because only it reads a
 * workspace's own key (ADR-090, ADR-091), and hands the picture to the API as
 * the person who asked, so it passes the ordinary upload.
 */
@Injectable()
export class ImageGenerationService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
  ) {}

  async generate(input: {
    request: GenerateImageRequest;
    userId: string;
    correlationId: string;
  }): Promise<GenerateImageResponse> {
    const { workspaceId, target } = await this.resolveTarget(input);
    const sourceAttachmentId = input.request.sourceAttachmentId ?? null;
    if (sourceAttachmentId !== null) await this.assertSource(sourceAttachmentId, input.userId);

    const settings = await this.settings.getForWorkspace(workspaceId);
    if (!settings['ai.enabled'] || !settings['ai.imageGenerationEnabled']) {
      return { outcome: 'failed', error: { code: 'unavailable' } };
    }

    let raw: unknown;
    try {
      raw = await this.queues.enqueueAndWait(
        QUEUE_NAMES.imageGeneration,
        {
          correlationId: input.correlationId,
          workspaceId,
          userId: input.userId,
          prompt: input.request.prompt,
          sourceAttachmentId,
          target,
        },
        { timeoutMs: IMAGE_GENERATION_WAIT_MS },
      );
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) throw error;
      this.logger.warn('Image generation timed out', { correlationId: input.correlationId });
      return { outcome: 'failed', error: { code: 'timed_out' } };
    }

    const result = imageGenerationResultSchema.parse(raw);
    if (result.outcome === 'failed') return result;

    const attachment = await this.prisma.attachment.findUniqueOrThrow({
      where: { id: result.attachmentId },
      select: {
        id: true,
        filename: true,
        mimeType: true,
        byteSize: true,
        documentId: true,
        conversationId: true,
      },
    });
    return {
      outcome: 'ready',
      image: {
        ...attachment,
        embedUrl: attachmentDownloadPath(attachment.id),
        model: result.model,
      },
    };
  }

  /**
   * A picture to change has to be one the caller may download, and a raster
   * picture: the worker reads it again as the caller, so this is the early,
   * free answer rather than the only check.
   */
  private async assertSource(attachmentId: string, userId: string): Promise<void> {
    const context = await this.access.findAttachmentContext(attachmentId, userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    assertPolicy(
      canDownloadAttachment(context.role, context.attachment, context.attachment.workspaceId),
    );
    if (!isAttachmentImageSource(context.attachment.mimeType)) {
      throw new AppError(
        'attachment_not_editable',
        `Attachment is ${context.attachment.mimeType}; only a PNG, JPEG, WebP, GIF or AVIF picture can be changed`,
        { mimeType: context.attachment.mimeType },
      );
    }
  }

  private async resolveTarget(input: {
    request: GenerateImageRequest;
    userId: string;
  }): Promise<{ workspaceId: string; target: ImageGenerationJob['target'] }> {
    const runId = currentAiRunId();
    const documentId = input.request.documentId ?? null;

    if (documentId !== null) {
      const context = await this.access.requireDocumentContext(documentId, input.userId);
      assertPolicy(canEditDocument(context.role, context.document));
      const payer = await resolveCoverPayer(
        { context, userId: input.userId, runId },
        coverPayerLookups(this.prisma),
      );
      return {
        workspaceId: payer.workspaceId,
        target: {
          kind: 'page',
          documentId,
          workspaceId: context.workspaceId,
          ...(runId === undefined ? {} : { runId }),
        },
      };
    }

    // Without a page the picture goes into the asking run's chat, and only a
    // run has one: a browser or an external agent names a page.
    const run =
      runId === undefined
        ? null
        : await this.prisma.aiRun.findUnique({
            where: { id: runId },
            select: {
              id: true,
              workspaceId: true,
              createdById: true,
              conversationId: true,
              documentId: true,
            },
          });
    if (run === null || run.conversationId === null || run.createdById !== input.userId) {
      throw new AppError(
        'ai_image_target_required',
        'Name the page the picture is for; only an AI run in a chat can draw into its chat',
      );
    }
    return {
      workspaceId: run.workspaceId,
      target: {
        kind: 'conversation',
        conversationId: run.conversationId,
        runId: run.id,
        documentId: run.documentId,
      },
    };
  }
}
