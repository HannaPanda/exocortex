import {
  ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE,
  ATTACHMENT_IMAGE_MAX_BYTES,
  type Locale,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { type ObjectStorage, renderImageForAgent } from '@exocortex/storage';

import { type ToolImageDescriber } from './tool-images';

/**
 * The language a workspace's pictures are described in: its owner's (ADR-155).
 *
 * A workspace has no language of its own, and the pages in it are mostly
 * written in the one its owner reads the interface in. Without an answer it
 * is German, like everywhere else (ADR-062).
 */
export async function pictureLanguage(prisma: PrismaClient, workspaceId: string): Promise<Locale> {
  const owner = await prisma.workspaceMember.findFirst({
    where: { workspaceId, role: 'OWNER' },
    orderBy: { createdAt: 'asc' },
    select: { user: { select: { locale: true } } },
  });
  return resolveLocale({ preference: owner?.user.locale ?? null });
}

/** "German" for `de`: the instruction around it is English. */
export function languageName(locale: Locale): string {
  return new Intl.DisplayNames(['en'], { type: 'language' }).of(locale) ?? locale;
}

/** The picture cannot be read or shown to a model, whoever is asked. */
export class PictureUnreadableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'PictureUnreadableError';
  }
}

/**
 * Has one stored picture described and keeps the words on its row, once for
 * everybody who reads them afterwards: a run on the page and the search.
 *
 * Answers `null` when the row changed meanwhile -- the file was deleted, or
 * somebody else described it first -- and then nothing is written: a deleted
 * file must not get its text back, and a screening must never end up beside
 * words it was not asked about.
 */
export async function writePictureDescription(input: {
  prisma: PrismaClient;
  storage: ObjectStorage;
  describer: { describe: ToolImageDescriber; model: string | null };
  picture: { id: string; storageKey: string; mimeType: string; filename: string };
  /** The description on the row now, which this one replaces. */
  previous: string | null;
  language: Locale;
}): Promise<string | null> {
  const { prisma, picture, describer } = input;
  const stream = await input.storage
    .getObject({ key: picture.storageKey })
    .catch((error: unknown) => {
      // A file that is gone will not come back; a storage that is down will.
      const cause = error instanceof Error ? error.cause : undefined;
      throw cause instanceof Error && cause.name === 'NoSuchKey'
        ? new PictureUnreadableError(error)
        : error;
    });
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  // Scaled like the image read an agent gets (ADR-088): a twelve-megapixel
  // photo is bandwidth and tokens a vision model does not use.
  const image = await renderImageForAgent(Buffer.concat(chunks), picture.mimeType, {
    maxEdge: ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE,
    maxBytes: ATTACHMENT_IMAGE_MAX_BYTES,
  }).catch((error: unknown) => {
    throw new PictureUnreadableError(error);
  });
  const description = (
    await describer.describe(
      { data: image.body.toString('base64'), mimeType: image.mimeType },
      picture.filename,
      languageName(input.language),
    )
  ).trim();
  if (description.length === 0) throw new PictureUnreadableError('empty description');
  const written = await prisma.attachment.updateMany({
    where: { id: picture.id, deletedAt: null, imageDescription: input.previous },
    data: {
      imageDescription: description,
      imageDescribedAt: new Date(),
      imageDescriptionModel: describer.model,
      imageDescriptionLanguage: input.language,
      imageDescribeAttempts: 0,
      imageDescribeRetryAt: null,
      // The answer was about other words, or about none (ADR-096).
      screening: null,
      screenedAt: null,
      screenModel: null,
      screenScore: null,
    },
  });
  return written.count === 0 ? null : description;
}
