import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canCreateDocument,
  canDownloadAttachment,
  canReadWorkspace,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type CreateNotionImportRequest,
  defaultNotionImportRootTitle,
  NOTION_IMPORTABLE_KINDS,
  type NotionImport,
  type NotionImportEntriesQuery,
  type NotionImportEntriesResponse,
  type NotionImportListResponse,
  QUEUE_NAMES,
  type StartNotionImportRequest,
} from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { assertStorageRoom } from '../attachments/storage-quota';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

import {
  mapNotionImport,
  mapNotionImportEntry,
  NOTION_IMPORT_ENTRY_SELECT,
} from './notion-import-mapper';

/** Imports one listing hands back, newest first. */
const MAX_LISTED = 50;

/**
 * Notion imports (issue #390, ADR-115): the API decides, the worker reads.
 *
 * An import belongs to the person who started it, like a chat's run: nobody
 * else reads it, and everybody else is answered `not_found`. What it may do
 * is decided here when it is asked for (the export readable, the target
 * writable) and again by the ordinary routes the worker writes through, as
 * that person, page by page.
 *
 * Starting is where the selection becomes state: every entry is marked
 * `EXCLUDED` (left out), `SKIPPED` (a kind this version does not bring
 * across, or under one) or stays `PENDING`, and the counts the progress is
 * measured against are written from those marks in the same transaction.
 */
@Injectable()
export class NotionImportsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
  ) {}

  async create(input: {
    workspaceId: string;
    userId: string;
    request: CreateNotionImportRequest;
  }): Promise<NotionImport> {
    const ids = [input.request.attachmentId, ...(input.request.additionalAttachmentIds ?? [])];
    if (new Set(ids).size !== ids.length) {
      throw AppError.validation('A part of the export is named twice');
    }
    // Every part is checked the same way: readable here, and a ZIP.
    const parts = [];
    for (const id of ids) parts.push(await this.readablePart(input.workspaceId, input.userId, id));
    const [first, ...more] = parts;
    if (first === undefined) throw AppError.validation('A Notion import needs its export');

    const targetDocumentId =
      input.request.targetDocumentId === undefined
        ? first.documentId
        : input.request.targetDocumentId;
    await this.requireWritableTarget(input.workspaceId, input.userId, targetDocumentId);

    const row = await this.prisma.notionImport.create({
      data: {
        workspaceId: input.workspaceId,
        createdById: input.userId,
        sourceAttachmentId: first.id,
        sourceFilename: first.filename,
        sourceBytes: first.byteSize,
        additionalParts: more.map((part) => ({
          attachmentId: part.id,
          filename: part.filename,
          byteSize: part.byteSize,
        })),
        targetDocumentId,
        status: 'ANALYZING',
      },
    });
    await this.enqueue('analyze', row.id);
    this.logger.info('Notion import created', {
      notionImportId: row.id,
      workspaceId: input.workspaceId,
      parts: parts.length,
    });
    return mapNotionImport(row);
  }

  /** One ZIP file of an export: an attachment of this workspace the caller may read. */
  private async readablePart(workspaceId: string, userId: string, attachmentId: string) {
    const context = await this.access.findAttachmentContext(attachmentId, userId);
    if (context === null || context.attachment.workspaceId !== workspaceId) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    const { attachment } = context;
    assertPolicy(canDownloadAttachment(context.role, attachment, attachment.workspaceId));
    if (attachment.mimeType !== 'application/zip') {
      throw AppError.validation('A Notion export is a ZIP file ("Markdown & CSV")');
    }
    return attachment;
  }

  async list(workspaceId: string, userId: string): Promise<NotionImportListResponse> {
    assertPolicy(canReadWorkspace(await this.access.findRole(workspaceId, userId)));
    const rows = await this.prisma.notionImport.findMany({
      where: { workspaceId, createdById: userId },
      orderBy: { createdAt: 'desc' },
      take: MAX_LISTED,
    });
    return { imports: rows.map(mapNotionImport) };
  }

  async read(importId: string, userId: string): Promise<NotionImport> {
    return mapNotionImport(await this.requireOwn(importId, userId));
  }

  async entries(
    importId: string,
    userId: string,
    query: NotionImportEntriesQuery,
  ): Promise<NotionImportEntriesResponse> {
    await this.requireOwn(importId, userId);
    const where: Prisma.NotionImportEntryWhereInput =
      query.status === undefined
        ? { importId, parentId: query.parentId ?? null }
        : { importId, status: query.status };
    const [rows, total] = await Promise.all([
      this.prisma.notionImportEntry.findMany({
        where,
        orderBy: query.status === undefined ? { position: 'asc' } : { path: 'asc' },
        skip: query.offset,
        take: query.limit,
        select: NOTION_IMPORT_ENTRY_SELECT,
      }),
      this.prisma.notionImportEntry.count({ where }),
    ]);
    return { entries: rows.map(mapNotionImportEntry), total };
  }

  async start(
    importId: string,
    userId: string,
    request: StartNotionImportRequest,
  ): Promise<NotionImport> {
    const row = await this.requireOwn(importId, userId);
    if (row.status !== 'READY') {
      throw AppError.conflict(`The import is ${row.status.toLowerCase()}, not ready to start`);
    }
    await this.requireWritableTarget(row.workspaceId, userId, row.targetDocumentId);

    const excluded = request.excludeEntryIds ?? [];
    const importable = [...NOTION_IMPORTABLE_KINDS];
    const updated = await this.prisma.$transaction(async (tx) => {
      // Left out: the chosen entries with everything under them.
      if (excluded.length > 0) {
        await tx.$executeRaw`
          WITH RECURSIVE subtree AS (
            SELECT id FROM notion_import_entry
             WHERE "importId" = ${importId} AND id IN (${Prisma.join(excluded)})
            UNION
            SELECT child.id FROM notion_import_entry child
              JOIN subtree ON child."parentId" = subtree.id
          )
          UPDATE notion_import_entry SET status = 'EXCLUDED', "updatedAt" = now()
           WHERE id IN (SELECT id FROM subtree)`;
      }
      // Files the filter leaves out (stage 3), by extension or by size.
      await this.excludeFiles(tx, importId, request);
      // Never brought across: an inner archive the worker could not open
      // (stage 4), which keeps the reason it was given while the export was
      // read; one analysed by an older version says `not_supported_yet`.
      await tx.$executeRaw`
        WITH RECURSIVE subtree AS (
          SELECT id FROM notion_import_entry
           WHERE "importId" = ${importId} AND status = 'PENDING'
             AND kind::text NOT IN (${Prisma.join(importable)})
          UNION
          SELECT child.id FROM notion_import_entry child
            JOIN subtree ON child."parentId" = subtree.id
        )
        UPDATE notion_import_entry
           SET status = 'SKIPPED', "errorCode" = coalesce("errorCode", 'not_supported_yet'),
               "updatedAt" = now()
         WHERE id IN (SELECT id FROM subtree) AND status = 'PENDING'`;
      const [planned, skipped, files] = await Promise.all([
        tx.notionImportEntry.count({ where: { importId, status: 'PENDING' } }),
        tx.notionImportEntry.count({ where: { importId, status: 'SKIPPED' } }),
        tx.notionImportEntry.aggregate({
          where: { importId, status: 'PENDING', kind: 'FILE' },
          _sum: { byteSize: true },
        }),
      ]);
      // The storage limit (issue #272, step 1c) refuses an upload before
      // anything is stored; an import is refused the same way before it
      // starts, against everything its chosen files will add, so it never
      // stops halfway with the rest of its files refused one by one. The
      // transaction rolls the selection back with it.
      await assertStorageRoom(
        this.prisma,
        this.settings,
        row.workspaceId,
        files._sum.byteSize ?? 0,
      );
      return tx.notionImport.update({
        where: { id: importId },
        data: {
          status: 'QUEUED',
          rootTitle: request.rootTitle ?? defaultNotionImportRootTitle(new Date()),
          plannedEntries: planned,
          skippedEntries: skipped,
          importedEntries: 0,
          failedEntries: 0,
          errorCode: null,
        },
      });
    });
    await this.enqueue('run', importId);
    this.logger.info('Notion import started', {
      notionImportId: importId,
      planned: updated.plannedEntries,
      excluded: excluded.length,
      excludedFileTypes: request.excludeFileExtensions?.length ?? 0,
      maxFileBytes: request.maxFileBytes ?? null,
    });
    return mapNotionImport(updated);
  }

  /**
   * Stops an import. One the worker is not busy with ends at once; a running
   * one is asked to stop and does so before its next page.
   */
  async cancel(importId: string, userId: string): Promise<NotionImport> {
    const row = await this.requireOwn(importId, userId);
    if (row.status === 'RUNNING') {
      return mapNotionImport(
        await this.prisma.notionImport.update({
          where: { id: importId },
          data: { cancelRequestedAt: row.cancelRequestedAt ?? new Date() },
        }),
      );
    }
    if (row.status === 'COMPLETED' || row.status === 'FAILED' || row.status === 'CANCELLED') {
      throw AppError.conflict(`The import is already ${row.status.toLowerCase()}`);
    }
    return mapNotionImport(
      await this.prisma.notionImport.update({
        where: { id: importId },
        data: { status: 'CANCELLED', cancelRequestedAt: new Date(), finishedAt: new Date() },
      }),
    );
  }

  /**
   * Runs an import again that stopped: every failed entry is tried again and
   * every one still open is done, while what was imported stays as it is.
   * One that stopped before its preview was ready reads the archive again.
   */
  async retry(importId: string, userId: string): Promise<NotionImport> {
    const row = await this.requireOwn(importId, userId);
    if (!['FAILED', 'CANCELLED', 'COMPLETED'].includes(row.status)) {
      throw AppError.conflict(`The import is ${row.status.toLowerCase()} and has nothing to retry`);
    }
    if (row.startedAt === null) {
      if (row.analyzedAt !== null) {
        throw AppError.conflict('The import was never started; start it instead');
      }
      const reset = await this.prisma.notionImport.update({
        where: { id: importId },
        data: { status: 'ANALYZING', errorCode: null, cancelRequestedAt: null, finishedAt: null },
      });
      await this.enqueue('analyze', importId);
      return mapNotionImport(reset);
    }
    await this.requireWritableTarget(row.workspaceId, userId, row.targetDocumentId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const reopened = await tx.notionImportEntry.updateMany({
        where: { importId, status: 'FAILED' },
        data: { status: 'PENDING', errorCode: null, errorDetail: null },
      });
      const pending = await tx.notionImportEntry.count({ where: { importId, status: 'PENDING' } });
      if (pending === 0) {
        throw AppError.conflict('Every chosen entry is already imported');
      }
      return tx.notionImport.update({
        where: { id: importId },
        data: {
          status: 'QUEUED',
          errorCode: null,
          cancelRequestedAt: null,
          finishedAt: null,
          failedEntries: { decrement: reopened.count },
        },
      });
    });
    await this.enqueue('run', importId);
    return mapNotionImport(updated);
  }

  /**
   * The file filter: a file whose extension is listed, or that is larger
   * than the limit, is left out like a branch somebody unticked. Its page
   * keeps the file's name as text.
   */
  private async excludeFiles(
    tx: Prisma.TransactionClient,
    importId: string,
    request: StartNotionImportRequest,
  ): Promise<void> {
    const extensions = request.excludeFileExtensions ?? [];
    if (extensions.length > 0) {
      await tx.$executeRaw`
        UPDATE notion_import_entry SET status = 'EXCLUDED', "updatedAt" = now()
         WHERE "importId" = ${importId} AND kind = 'FILE' AND status = 'PENDING'
           AND coalesce(lower(substring(path from '\.([^./]+)$')), '') IN (${Prisma.join(extensions)})`;
    }
    if (request.maxFileBytes !== undefined) {
      await tx.notionImportEntry.updateMany({
        where: {
          importId,
          kind: 'FILE',
          status: 'PENDING',
          byteSize: { gt: request.maxFileBytes },
        },
        data: { status: 'EXCLUDED' },
      });
    }
  }

  private async enqueue(kind: 'analyze' | 'run', importId: string): Promise<void> {
    await this.queues.enqueue(QUEUE_NAMES.notionImport, {
      correlationId: currentCorrelationId(),
      kind,
      importId,
    });
  }

  private async requireOwn(importId: string, userId: string) {
    const row = await this.prisma.notionImport.findUnique({ where: { id: importId } });
    // Somebody else's import does not exist for the caller.
    if (row === null || row.createdById !== userId) throw AppError.notFound('Notion import');
    assertPolicy(canReadWorkspace(await this.access.findRole(row.workspaceId, userId)));
    return row;
  }

  private async requireWritableTarget(
    workspaceId: string,
    userId: string,
    targetDocumentId: string | null,
  ): Promise<void> {
    const role = await this.access.requireRoleAnchoredAt(workspaceId, userId, targetDocumentId);
    assertPolicy(canCreateDocument(role));
    if (targetDocumentId === null) return;
    const target = await this.prisma.document.findUnique({
      where: { id: targetDocumentId },
      select: { workspaceId: true, archivedAt: true },
    });
    if (target === null || target.workspaceId !== workspaceId) {
      throw AppError.notFound('Target document');
    }
    if (target.archivedAt !== null) {
      throw new AppError('document_archived', 'Cannot import into an archived page');
    }
  }
}
