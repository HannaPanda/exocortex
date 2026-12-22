import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canCreateDocument, canEditDocument, canReadDocument } from '@exocortex/auth';
import {
  type CopiedCellFile,
  type DatabaseRowIdsRequest,
  type DocumentSummary,
  type DuplicateDatabaseRowsResponse,
  type TrashDatabaseRowsResponse,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import {
  copyDocumentForNewPage,
  type ProseMirrorDocument,
  proseMirrorJsonToYjsState,
  renameAttachments,
  yjsStateToProseMirrorJson,
} from '@exocortex/editor';

import { CellFileCopyService, copiedValue } from '../attachments/cell-file-copy.service';
import { PageFileCopyService, type PageFilePlan } from '../attachments/page-file-copy.service';
import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import {
  DOCUMENT_SELECT,
  type DocumentRow,
  toCoverPreset,
  toIconColor,
} from '../documents/document-shape';
import { DocumentsService } from '../documents/documents.service';
import { PRISMA } from '../platform/platform.module';

import { DatabaseRowsService } from './database-rows.service';

/** A row read once: measured with the others, then copied. */
interface RowToCopy {
  row: DocumentRow;
  document: ProseMirrorDocument;
  plan: PageFilePlan;
}

/**
 * What the row handle and the selection bar of a table do besides writing
 * values (issue #244): putting rows in the trash and duplicating them, several
 * at once and in one request.
 *
 * Both are built from the ordinary page operations, because a row is an
 * ordinary page (ADR-011): the trash is `DocumentsService.archive`, so a row
 * comes back exactly the way any page does, and a copy is made the way a page
 * made from a template is (ADR-039) -- from the canonical Yjs state, with new
 * block ids, never through Markdown.
 */
@Injectable()
export class DatabaseRowActionsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly rows: DatabaseRowsService,
    private readonly documents: DocumentsService,
    private readonly outbox: OutboxService,
    private readonly cellFiles: CellFileCopyService,
    private readonly pageFiles: PageFileCopyService,
  ) {}

  /**
   * Puts the rows in the trash. Every row is checked before the first one
   * moves, so a refusal leaves the selection as it was; after that each row
   * is archived on its own, as a page is, and comes back on its own.
   */
  async trash(input: {
    collectionDocumentId: string;
    userId: string;
    request: DatabaseRowIdsRequest;
    correlationId: string;
  }): Promise<TrashDatabaseRowsResponse> {
    await this.rows.requireCollection(input.collectionDocumentId, input.userId);
    const rowIds = [...new Set(input.request.rowIds)];
    await this.rows.requireRowsOf({
      collectionDocumentId: input.collectionDocumentId,
      rowIds,
      userId: input.userId,
      check: (context) => assertPolicy(canEditDocument(context.role, context.document)),
    });

    const archived: DocumentSummary[] = [];
    for (const rowId of rowIds) {
      const result = await this.documents.archive({
        documentId: rowId,
        userId: input.userId,
        correlationId: input.correlationId,
      });
      const { archivedDescendants, ...row } = result;
      archived.push(row, ...archivedDescendants);
    }
    return { archived };
  }

  /**
   * A copy of each row directly below it: same title, icon, cover, text and
   * values, new block ids and no link back. Its files are copies of its own,
   * those of its FILES cells (issue #316) as well as those its text and cover
   * show (issue #414), so nothing that happens to the source empties it.
   */
  async duplicate(input: {
    collectionDocumentId: string;
    userId: string;
    request: DatabaseRowIdsRequest;
    correlationId: string;
  }): Promise<DuplicateDatabaseRowsResponse> {
    const collection = await this.rows.requireCollection(input.collectionDocumentId, input.userId);
    assertPolicy(canCreateDocument(collection.role));
    const rowIds = [...new Set(input.request.rowIds)];
    await this.rows.requireRowsOf({
      collectionDocumentId: input.collectionDocumentId,
      rowIds,
      userId: input.userId,
      check: (context) =>
        assertPolicy(canReadDocument(context.role, context.document, context.workspaceId)),
    });

    const sources = new Map<string, RowToCopy>();
    for (const rowId of rowIds) {
      sources.set(rowId, await this.readRow(rowId, collection.workspaceId, input.userId));
    }
    // Every copy's files against the storage limit before the first row is
    // made (issue #272, step 1c), so a refusal leaves no half batch.
    await this.cellFiles.assertRoomForRows(
      collection.workspaceId,
      rowIds,
      [...sources.values()].reduce((sum, { plan }) => sum + plan.bytes, 0),
    );

    const copies: string[] = [];
    const copiedFiles: CopiedCellFile[] = [];
    for (const [rowId, source] of sources) {
      const copy = await this.duplicateOne({
        source,
        collectionDocumentId: input.collectionDocumentId,
        workspaceId: collection.workspaceId,
        rowId,
        userId: input.userId,
        correlationId: input.correlationId,
      });
      copies.push(copy.id);
      copiedFiles.push(...copy.copiedFiles);
    }
    return {
      rows: await Promise.all(
        copies.map((id) => this.rows.toRowResponse(input.collectionDocumentId, id)),
      ),
      copiedFiles,
    };
  }

  private async readRow(rowId: string, workspaceId: string, userId: string): Promise<RowToCopy> {
    const [row, content] = await Promise.all([
      this.prisma.document.findUniqueOrThrow({ where: { id: rowId }, select: DOCUMENT_SELECT }),
      this.prisma.documentContent.findUnique({
        where: { documentId: rowId },
        select: { yjsState: true },
      }),
    ]);
    if (content === null) throw AppError.notFound('Document content');
    const copy = copyDocumentForNewPage(yjsStateToProseMirrorJson(content.yjsState));
    const plan = await this.pageFiles.plan({
      attachmentIds: copy.attachmentIds,
      coverAttachmentId: row.coverAttachmentId,
      workspaceId,
      userId,
    });
    return { row, document: copy.document, plan };
  }

  private async duplicateOne(input: {
    source: RowToCopy;
    collectionDocumentId: string;
    workspaceId: string;
    rowId: string;
    userId: string;
    correlationId: string;
  }): Promise<{ id: string; copiedFiles: CopiedCellFile[] }> {
    const { row: source, document, plan } = input.source;
    // Never a UNIQUE_ID value: the copy got its own number from the database
    // when it was created (issue #339).
    const values = await this.prisma.documentPropertyValue.findMany({
      where: { documentId: input.rowId, property: { type: { not: 'UNIQUE_ID' } } },
    });
    const pageFiles = await this.pageFiles.copy(plan, input);
    const iconColor = toIconColor(source.iconColor);
    const created = await this.documents
      .create({
        workspaceId: input.workspaceId,
        userId: input.userId,
        request: {
          type: 'PAGE',
          title: source.title,
          parentId: input.collectionDocumentId,
          afterSiblingId: input.rowId,
          ...(source.icon === null ? {} : { icon: source.icon }),
          ...(iconColor === null ? {} : { iconColor }),
        },
        correlationId: input.correlationId,
        initialYjsState: proseMirrorJsonToYjsState(renameAttachments(document, pageFiles.ids)),
      })
      .catch(async (error: unknown) => {
        await this.pageFiles.discard(pageFiles);
        throw error;
      });
    const pageCopies = await this.pageFiles.attach(pageFiles, {
      documentId: created.id,
      workspaceId: input.workspaceId,
      correlationId: input.correlationId,
    });

    // The cover is a second request for the reason the template copy gives:
    // `documents.update` is the one place that checks an attachment may be one.
    const coverCopy =
      source.coverAttachmentId === null ? undefined : pageFiles.ids.get(source.coverAttachmentId);
    if (coverCopy !== undefined) {
      await this.documents.update({
        documentId: created.id,
        userId: input.userId,
        request: {
          coverAttachmentId: coverCopy,
          coverPosition: source.coverPosition,
        },
        correlationId: input.correlationId,
      });
    }

    // A gallery cover is only a name, so it carries over as one (issue #335).
    const coverPreset = toCoverPreset(source.coverPreset);
    if (source.coverAttachmentId === null && coverPreset !== null) {
      await this.documents.update({
        documentId: created.id,
        userId: input.userId,
        request: { coverPreset },
        correlationId: input.correlationId,
      });
    }

    // Before the values, because a FILES value names the copies.
    const files = await this.cellFiles.copy({
      values,
      targetRowId: created.id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      correlationId: input.correlationId,
    });

    if (values.length > 0) {
      // Same database, so every value names a column that exists here. The
      // event is the one `create` with values writes: a rule watching for
      // filled-in rows sees the copy arrive filled in.
      await this.prisma.$transaction(async (tx) => {
        await tx.documentPropertyValue.createMany({
          data: values.map((value) => ({
            documentId: created.id,
            propertyId: value.propertyId,
            textValue: value.textValue,
            numberValue: value.numberValue,
            boolValue: value.boolValue,
            dateValue: value.dateValue,
            dateEndValue: value.dateEndValue,
            dateAllDay: value.dateAllDay,
            jsonValue: copiedValue(files.values, value),
          })),
        });
        await this.outbox.writeEvent(tx, {
          workspaceId: input.workspaceId,
          type: 'database.row.updated',
          payload: { documentId: input.collectionDocumentId, rowId: created.id },
          correlationId: input.correlationId,
        });
      });
    }
    return { id: created.id, copiedFiles: [...pageCopies, ...files.copiedFiles] };
  }
}
