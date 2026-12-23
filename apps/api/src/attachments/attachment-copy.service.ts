import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { QUEUE_NAMES } from '@exocortex/contracts';
import { attachmentTextJobOptions, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import {
  buildAttachmentKey,
  buildAttachmentPreviewKey,
  type ObjectStorage,
} from '@exocortex/storage';

import { LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';

/** The whole row, because almost all of it comes along. */
export type AttachmentCopySource = Awaited<
  ReturnType<PrismaClient['attachment']['findMany']>
>[number];

export interface AttachmentCopyResult {
  id: string;
  /** The copy carries text its page's search projection has to take up. */
  hasText: boolean;
  /** The source was still being read, so the copy has to be read itself. */
  unread: boolean;
}

/** The extension at the end of a server-built key (`buildAttachmentKey`). */
function keyExtension(key: string): string {
  return /\.([a-z0-9]{1,10})$/.exec(key)?.[1] ?? 'bin';
}

/**
 * Copies one stored file into a new attachment of the same workspace: for the
 * cells of a copied row (`CellFileCopyService`) and for the text and the cover
 * of a copied page (`PageFileCopyService`). It checks neither access nor the
 * storage limit; its callers do, over everything they copy.
 *
 * What hangs on the file and still describes the same bytes comes along:
 * the extracted text with its page starts, the correction, the screening and
 * the preview. Re-reading every copied PDF would send it through the
 * extraction engine again for the text it already has.
 *
 * The uploader stays the source's uploader. Trust in a file's text (ADR-096)
 * is trust in the person whose words it is, and copying a row does not make
 * those words the copier's: the copy is trusted for exactly the reader the
 * original is trusted for, and for nobody else. Taking the copier as
 * uploader would let anybody turn a colleague's screened file into their own
 * by duplicating a row; asking the screening again would change nothing about
 * whose text it is.
 */
@Injectable()
export class AttachmentCopyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /**
   * One file as a new attachment. `documentId` null makes one on no page yet;
   * whoever asks for that puts it on its page or discards it. Until then it
   * carries the cover mark, which is what the hourly sweep of unused files
   * goes by: a process that ends in between leaves nothing for good. An
   * `unread` copy is for the caller to hand to `read` once it has its page.
   */
  async copyOne(input: {
    source: AttachmentCopySource;
    documentId: string | null;
    propertyId: string | null;
    workspaceId: string;
    userId: string;
    correlationId: string;
  }): Promise<AttachmentCopyResult> {
    const { source } = input;
    // A file still being read gets its own reading: the job running for the
    // source writes only the source's row.
    const stillReading = source.textStatus === 'PENDING';
    const text = stillReading
      ? { textStatus: 'PENDING' as const }
      : {
          extractedText: source.extractedText,
          textStatus: source.textStatus,
          textExtractedAt: source.textExtractedAt,
          textExtractionError: source.textExtractionError,
          textErrorCode: source.textErrorCode,
          textMetadata: source.textMetadata ?? undefined,
          textTruncated: source.textTruncated,
          textPageStarts: source.textPageStarts,
          correctedText: source.correctedText,
          textCorrectedAt: source.textCorrectedAt,
          textCorrectedById: source.textCorrectedById,
          screening: source.screening,
          screenedAt: source.screenedAt,
          screenModel: source.screenModel,
          screenScore: source.screenScore,
        };

    const row = await this.prisma.attachment.create({
      data: {
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        isCover: input.documentId === null,
        filename: source.filename,
        mimeType: source.mimeType,
        byteSize: source.byteSize,
        storageKey: `pending:${randomUUID()}`,
        checksum: source.checksum,
        createdById: source.createdById,
        fetchedFromUrl: source.fetchedFromUrl,
        propertyId: input.propertyId,
        imageDescription: source.imageDescription,
        imageDescribedAt: source.imageDescribedAt,
        imageDescriptionModel: source.imageDescriptionModel,
        imageDescriptionLanguage: source.imageDescriptionLanguage,
        ...text,
      },
      select: { id: true },
    });

    const storageKey = buildAttachmentKey({
      workspaceId: input.workspaceId,
      attachmentId: row.id,
      extension: keyExtension(source.storageKey),
    });
    const metadata = {
      workspaceId: input.workspaceId,
      uploadedBy: source.createdById,
      copiedBy: input.userId,
      copiedFrom: source.id,
    };
    try {
      await this.storage.copyObject({
        sourceKey: source.storageKey,
        key: storageKey,
        contentType: source.mimeType,
        filename: source.filename,
        metadata,
      });
    } catch (error) {
      // Never leave a row pointing at an object that does not exist.
      await this.prisma.attachment.delete({ where: { id: row.id } });
      throw error;
    }

    const preview = await this.copyPreview({ source, storageKey, metadata, attachmentId: row.id });
    await this.prisma.attachment.update({
      where: { id: row.id },
      data: { storageKey, ...preview },
    });

    return {
      id: row.id,
      hasText: !stillReading && source.textStatus === 'READY',
      unread: stillReading,
    };
  }

  /** Reads the text of a copy whose source was not read yet. */
  async read(
    attachmentId: string,
    input: { workspaceId: string; correlationId: string },
  ): Promise<void> {
    await this.queues.enqueue(
      QUEUE_NAMES.attachmentText,
      {
        correlationId: input.correlationId,
        attachmentId,
        workspaceId: input.workspaceId,
        reason: 'upload',
      },
      await attachmentTextJobOptions(this.prisma, attachmentId, 'upload'),
    );
  }

  /** Takes copies back that never got a page: objects first, then the rows. */
  async discard(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = await this.prisma.attachment.findMany({
      where: { id: { in: [...ids] }, documentId: null },
      select: { id: true, storageKey: true, previewKey: true },
    });
    for (const row of rows) {
      for (const key of [row.storageKey, row.previewKey]) {
        if (key !== null && !key.startsWith('pending:')) await this.storage.deleteObject({ key });
      }
      await this.prisma.attachment.delete({ where: { id: row.id } });
    }
  }

  /**
   * The downscaled copy, best effort like the one an upload makes: without it
   * a reader is served the original, which is what an absent preview means.
   */
  private async copyPreview(input: {
    source: {
      previewKey: string | null;
      previewMimeType: string | null;
      previewByteSize: number | null;
      filename: string;
    };
    storageKey: string;
    metadata: Record<string, string>;
    attachmentId: string;
  }): Promise<{ previewKey?: string; previewMimeType?: string; previewByteSize?: number }> {
    const { previewKey, previewMimeType, previewByteSize } = input.source;
    if (previewKey === null || previewMimeType === null || previewByteSize === null) return {};
    const key = buildAttachmentPreviewKey({
      storageKey: input.storageKey,
      extension: keyExtension(previewKey),
    });
    try {
      await this.storage.copyObject({
        sourceKey: previewKey,
        key,
        contentType: previewMimeType,
        filename: input.source.filename,
        metadata: input.metadata,
      });
    } catch (error) {
      this.logger.error('Could not copy image preview, serving the original', error, {
        attachmentId: input.attachmentId,
      });
      return {};
    }
    return { previewKey: key, previewMimeType, previewByteSize };
  }
}
