import { setTimeout } from 'node:timers/promises';

import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canDeleteAttachment,
  canEditDocument,
  canReadWorkspace,
  type DocumentPolicySubject,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  attachmentDownloadPath,
  type DeletedFilesResponse,
  isAttachmentImageSource,
  QUEUE_NAMES,
  type RestoredFilePlace,
  type RestoreFileResponse,
  type WorkspaceRole,
} from '@exocortex/contracts';
import {
  attachmentTextJobOptions,
  DELETED_ATTACHMENT_TEXT,
  type PrismaClient,
  resolveFilesTarget,
} from '@exocortex/database';
import {
  copyDocumentForNewPage,
  type ProseMirrorNode,
  serializeMarkdown,
  yjsStateToProseMirrorJson,
} from '@exocortex/editor';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { toAttachmentContract } from '../attachments/attachment-contract';
import { reindexPageOfAttachment } from '../attachments/attachment-search-reindex';
import { CellFilesService } from '../attachments/cell-files.service';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { DocumentContentService } from './document-content.service';

/** The most files one answer lists; what is older is reached by page. */
const MAX_LISTED_FILES = 500;

/**
 * How long after a deletion the stored page may still show the block that went
 * with the file: the collaboration server saves an open page two seconds after
 * the last change.
 */
const PAGE_SAVE_LAG_MS = 3_000;

interface FileAction {
  attachmentId: string;
  userId: string;
  correlationId: string;
}

/**
 * The trash for files (issue #413, addendum to ADR-132): what lies in it, back
 * onto its page, or gone for good.
 *
 * Deleting is `AttachmentsService.delete`. Whoever may delete a file may see
 * it here, restore it and purge it: one rule for the way in and the way out.
 * It lives with the documents because restoring may have to write the page.
 */
@Injectable()
export class DeletedFilesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly access: WorkspaceAccessService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly cells: CellFilesService,
    private readonly content: DocumentContentService,
  ) {}

  async list(input: {
    workspaceId: string;
    userId: string;
    documentId?: string;
  }): Promise<DeletedFilesResponse> {
    const { role, documentIds } = await this.reach(input);
    const [rows, settings] = await Promise.all([
      this.prisma.attachment.findMany({
        where: {
          workspaceId: input.workspaceId,
          restorable: true,
          ...(documentIds === null ? {} : { documentId: { in: documentIds } }),
        },
        select: {
          id: true,
          workspaceId: true,
          documentId: true,
          filename: true,
          mimeType: true,
          byteSize: true,
          previewByteSize: true,
          storageKey: true,
          createdById: true,
          createdAt: true,
          deletedAt: true,
          deletedBy: { select: { id: true, name: true } },
          document: { select: { id: true, title: true, workspaceId: true, archivedAt: true } },
        },
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      }),
      this.settings.get(),
    ]);
    const mine = rows.filter(
      (row) => canDeleteAttachment(role, row, input.userId, row.document).allowed,
    );
    const listed = mine.slice(0, MAX_LISTED_FILES);
    return {
      files: listed.map((row) => ({
        ...toAttachmentContract(row),
        documentTitle: row.document?.title ?? null,
        deletedAt: (row.deletedAt as Date).toISOString(),
        deletedBy: row.deletedBy,
      })),
      truncated: mine.length > listed.length,
      totalBytes: listed.reduce((sum, row) => sum + row.byteSize + (row.previewByteSize ?? 0), 0),
      retentionDays: settings['retention.deletedFileDays'],
    };
  }

  async restore(input: FileAction): Promise<RestoreFileResponse> {
    const { attachment, role, page } = await this.requireDeleted(input);
    const attachmentId = attachment.id;
    const { documentId, propertyId, isCover, textStatus } =
      await this.prisma.attachment.findUniqueOrThrow({
        where: { id: attachmentId },
        select: { documentId: true, propertyId: true, isCover: true, textStatus: true },
      });
    // Back into the cell only for somebody who may edit the row; for anybody
    // else, or without the column, it comes back as a file of the page.
    const mayEdit = page !== null && canEditDocument(role, page).allowed;
    const target =
      documentId === null || propertyId === null || !mayEdit
        ? null
        : await resolveFilesTarget(this.prisma, { rowId: documentId, propertyId });
    const toCell =
      target === null || documentId === null || propertyId === null
        ? null
        : {
            cell: { ...target, rowId: documentId, propertyId },
            attachmentId,
            workspaceId: attachment.workspaceId,
            correlationId: input.correlationId,
          };

    const cover = await this.prisma.$transaction(async (tx) => {
      const back = await tx.attachment.updateMany({
        // `restorable` is what the nightly job and a purge take first, so a
        // file whose objects are about to go cannot come back.
        where: { id: attachmentId, restorable: true },
        data: {
          deletedAt: null,
          restorable: false,
          deletedById: null,
          // Both marks tell a sweep "collect me once nothing names me". A file
          // that finds no place of that kind is a file of the page now.
          isCover: false,
          ...(toCell === null ? { propertyId: null } : {}),
        },
      });
      if (back.count === 0) throw notInTrash();
      await this.outbox.writeAudit(tx, {
        workspaceId: attachment.workspaceId,
        actorId: input.userId,
        action: 'attachment.restored',
        targetType: 'attachment',
        targetId: attachmentId,
        correlationId: input.correlationId,
        metadata: { filename: attachment.filename },
      });
      // With the restore, not after it: a live cell file no cell names is what
      // the daily sweep deletes.
      if (toCell !== null) await this.cells.appendToCell(tx, toCell);
      if (!isCover || documentId === null) return false;
      const covered = await tx.document.updateMany({
        where: { id: documentId, coverAttachmentId: null, coverPreset: null, archivedAt: null },
        data: { coverAttachmentId: attachmentId },
      });
      if (covered.count === 0) return false;
      await tx.attachment.update({ where: { id: attachmentId }, data: { isCover: true } });
      // Whoever has the page open sees its cover come back.
      await this.outbox.writeEvent(tx, {
        workspaceId: attachment.workspaceId,
        type: 'document.updated',
        payload: { documentId },
        correlationId: input.correlationId,
      });
      return true;
    });

    let place: RestoredFilePlace = 'none';
    if (cover) place = 'cover';
    else if (toCell !== null) {
      await this.cells.announceCell(toCell);
      place = 'cell';
    } else if (documentId !== null && page !== null) {
      try {
        place = await this.showOnPage({ ...input, documentId, attachment, role, page });
      } catch (error) {
        // The file is back either way; it only has no block, and the answer says so.
        this.logger.warn('A restored file could not be shown on its page', {
          attachmentId,
          documentId,
          reason: error instanceof Error ? error.message : String(error),
          correlationId: input.correlationId,
        });
      }
    }

    if (textStatus === 'PENDING') {
      await this.queues.enqueue(
        QUEUE_NAMES.attachmentText,
        {
          correlationId: input.correlationId,
          attachmentId,
          workspaceId: attachment.workspaceId,
          reason: 'upload',
        },
        await attachmentTextJobOptions(this.prisma, attachmentId, 'upload'),
      );
    } else if (textStatus === 'READY' || isAttachmentImageSource(attachment.mimeType)) {
      await reindexPageOfAttachment(this.queues, attachment, input.correlationId);
    }

    const row = await this.prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
    return { attachment: toAttachmentContract(row), place };
  }

  /** Out of the trash for good: objects and text go now, the row with the retention. */
  async purge(input: FileAction): Promise<void> {
    const { attachment } = await this.requireDeleted(input);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.attachment.updateMany({
        where: { id: attachment.id, restorable: true },
        data: { restorable: false, ...DELETED_ATTACHMENT_TEXT },
      });
      if (claimed.count === 0) throw notInTrash();
      await this.outbox.writeAudit(tx, {
        workspaceId: attachment.workspaceId,
        actorId: input.userId,
        action: 'attachment.purged',
        targetType: 'attachment',
        targetId: attachment.id,
        correlationId: input.correlationId,
        metadata: { filename: attachment.filename },
      });
    });
    for (const key of [attachment.storageKey, attachment.previewKey]) {
      if (key === null) continue;
      try {
        await this.storage.deleteObject({ key });
      } catch (error) {
        // The row says deleted; the retention job asks for the object again.
        this.logger.error('Failed to delete the object of a purged file', error, {
          attachmentId: attachment.id,
          storageKey: key,
          correlationId: input.correlationId,
        });
      }
    }
  }

  /** The caller's role, and the pages the answer is limited to (null for all). */
  private async reach(input: {
    workspaceId: string;
    userId: string;
    documentId?: string;
  }): Promise<{ role: WorkspaceRole; documentIds: string[] | null }> {
    if (input.documentId !== undefined) {
      const page = await this.access.requireDocumentContext(input.documentId, input.userId);
      if (page.workspaceId !== input.workspaceId) throw AppError.notFound('Document');
      return { role: page.role, documentIds: [input.documentId] };
    }
    const scoped = await this.access.requireScopedRole(input.workspaceId, input.userId);
    assertPolicy(canReadWorkspace(scoped.role));
    return {
      role: scoped.role,
      documentIds: scoped.documentIds === null ? null : [...scoped.documentIds],
    };
  }

  private async requireDeleted(input: FileAction) {
    const context = await this.access.findAttachmentContext(input.attachmentId, input.userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    assertPolicy(canDeleteAttachment(context.role, context.attachment, input.userId, context.page));
    if (context.attachment.deletedAt === null) throw notInTrash();
    return context;
  }

  /**
   * A block at the end of the page when nothing on it names the file any more:
   * deleting usually took the block along, and a file that came back unseen
   * would look as if it had not.
   */
  private async showOnPage(
    input: FileAction & {
      documentId: string;
      attachment: { filename: string; mimeType: string; deletedAt: Date | string | null };
      role: WorkspaceRole;
      page: DocumentPolicySubject;
    },
  ): Promise<RestoredFilePlace> {
    let shows = await this.pageShows(input.documentId, input.attachmentId);
    const lag =
      PAGE_SAVE_LAG_MS - (Date.now() - new Date(input.attachment.deletedAt ?? 0).getTime());
    if (shows === true && lag > 0) {
      // Taken back at once: the page's own save may still be on its way.
      await setTimeout(lag);
      shows = await this.pageShows(input.documentId, input.attachmentId);
    }
    if (shows === null) return 'none';
    if (shows) return 'shown';
    if (!canEditDocument(input.role, input.page).allowed) return 'none';
    await this.content.write({
      documentId: input.documentId,
      userId: input.userId,
      request: {
        markdown: serializeMarkdown({
          type: 'doc',
          content: [blockFor(input.attachmentId, input.attachment)],
        }),
        mode: 'append',
      },
      correlationId: input.correlationId,
      source: 'api',
      // One block that stood there before; a full page must not lose the file.
      growth: 'exempt',
    });
    return 'appended';
  }

  /** Whether a block of the stored page names the file; null where no block can. */
  private async pageShows(documentId: string, attachmentId: string): Promise<boolean | null> {
    const row = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { type: true, content: { select: { yjsState: true } } },
    });
    if (row === null || row.content === null || row.type !== 'PAGE') return null;
    const page = yjsStateToProseMirrorJson(new Uint8Array(row.content.yjsState));
    return copyDocumentForNewPage(page).attachmentIds.includes(attachmentId);
  }
}

function notInTrash(): AppError {
  return AppError.notFound('File in the trash');
}

/** The block that shows a file of this type. */
function blockFor(id: string, file: { filename: string; mimeType: string }): ProseMirrorNode {
  const src = attachmentDownloadPath(id);
  if (file.mimeType.startsWith('image/')) {
    return { type: 'image', attrs: { src, alt: file.filename } };
  }
  const type = file.mimeType.startsWith('video/')
    ? 'video'
    : file.mimeType.startsWith('audio/')
      ? 'audio'
      : file.mimeType === 'application/pdf'
        ? 'pdf'
        : 'fileAttachment';
  return { type, attrs: { src, name: file.filename } };
}
