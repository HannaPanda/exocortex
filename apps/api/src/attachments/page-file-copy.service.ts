import { Inject, Injectable } from '@nestjs/common';

import { canDownloadAttachment, WorkspaceAccessService } from '@exocortex/auth';
import { type CopiedCellFile, QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';

import { LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';

import {
  type AttachmentCopyResult,
  AttachmentCopyService,
  type AttachmentCopySource,
} from './attachment-copy.service';

/** What a copied page needs copies of, and how much room they take. */
export interface PageFilePlan {
  sources: AttachmentCopySource[];
  /** Files the page shows that stay references: gone, or not this person's to copy. */
  left: number;
  bytes: number;
}

export interface PageFileCopies {
  /** The source's id to the copy's. */
  ids: ReadonlyMap<string, string>;
  copies: readonly AttachmentCopyResult[];
}

/**
 * The files a page's text and cover show, copied for a page made from it
 * (issue #414, ADR-039): by a template or by duplicating a row. A copy owns
 * its files, so nothing that happens to the original empties it.
 *
 * Three steps, because the copies have to exist before the page that names
 * them and the page before they can hang on it: `plan` decides and measures,
 * `copy` makes attachments on no page, `attach` puts them on the new one.
 * Whoever fails in between calls `discard`.
 *
 * Only a file the person may download themselves is copied. A page can name
 * any id, and a copy hangs on a page of the copier's: without the check,
 * naming a file of a page one cannot read would be a way to read it.
 */
@Injectable()
export class PageFileCopyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly files: AttachmentCopyService,
  ) {}

  async plan(input: {
    attachmentIds: readonly string[];
    coverAttachmentId: string | null;
    workspaceId: string;
    userId: string;
  }): Promise<PageFilePlan> {
    const ids = [
      ...new Set([
        ...input.attachmentIds,
        ...(input.coverAttachmentId === null ? [] : [input.coverAttachmentId]),
      ]),
    ];
    if (ids.length === 0) return { sources: [], left: 0, bytes: 0 };
    const rows = await this.prisma.attachment.findMany({
      where: {
        id: { in: ids },
        workspaceId: input.workspaceId,
        deletedAt: null,
        conversationId: null,
      },
    });
    const sources: AttachmentCopySource[] = [];
    for (const row of rows) {
      if (row.storageKey.startsWith('pending:')) continue;
      const context = await this.access.findAttachmentContext(row.id, input.userId);
      if (
        context !== null &&
        canDownloadAttachment(context.role, context.attachment, input.workspaceId).allowed
      ) {
        sources.push(row);
      }
    }
    return {
      sources,
      left: ids.length - sources.length,
      bytes: sources.reduce((sum, row) => sum + row.byteSize + (row.previewByteSize ?? 0), 0),
    };
  }

  /** Makes the copies, on no page yet. A failure takes back the ones already made. */
  async copy(
    plan: PageFilePlan,
    input: { workspaceId: string; userId: string; correlationId: string },
  ): Promise<PageFileCopies> {
    const ids = new Map<string, string>();
    const copies: AttachmentCopyResult[] = [];
    try {
      for (const source of plan.sources) {
        const copy = await this.files.copyOne({
          source,
          documentId: null,
          propertyId: null,
          workspaceId: input.workspaceId,
          userId: input.userId,
          correlationId: input.correlationId,
        });
        ids.set(source.id, copy.id);
        copies.push(copy);
      }
    } catch (error) {
      await this.discard({ ids, copies });
      throw error;
    }
    return { ids, copies };
  }

  /** Puts the copies on the page that names them, and has their text read and indexed there. */
  async attach(
    copies: PageFileCopies,
    input: { documentId: string; workspaceId: string; correlationId: string },
  ): Promise<CopiedCellFile[]> {
    if (copies.copies.length === 0) return [];
    await this.prisma.attachment.updateMany({
      where: { id: { in: copies.copies.map((copy) => copy.id) }, documentId: null },
      data: { documentId: input.documentId },
    });
    for (const copy of copies.copies) {
      if (copy.unread) await this.files.read(copy.id, input);
    }
    if (copies.copies.some((copy) => copy.hasText)) {
      await this.queues.enqueue(QUEUE_NAMES.searchIndexing, {
        correlationId: input.correlationId,
        documentId: input.documentId,
        workspaceId: input.workspaceId,
        reason: 'attachment_text',
      });
    }
    return [...copies.ids].map(([sourceAttachmentId, attachmentId]) => ({
      rowId: input.documentId,
      propertyId: null,
      sourceAttachmentId,
      attachmentId,
    }));
  }

  /** Never hides why the page was not made; what it cannot remove it names. */
  async discard(copies: PageFileCopies): Promise<void> {
    const ids = copies.copies.map((copy) => copy.id);
    await this.files.discard(ids).catch((error: unknown) => {
      this.logger.error('Could not remove the copies of a page that was not made', error, {
        attachmentIds: ids,
      });
    });
  }
}
