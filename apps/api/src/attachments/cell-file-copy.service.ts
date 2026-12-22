import { Inject, Injectable } from '@nestjs/common';

import { type CopiedCellFile, QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';

import { LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { AttachmentCopyService } from './attachment-copy.service';
import { assertStorageRoom } from './storage-quota';

/** A stored value as `documentPropertyValue.findMany` returns it. */
export interface CopyableValue {
  propertyId: string;
  jsonValue: unknown;
}

export interface CellFileCopies {
  /**
   * The FILES values for the new row, by column: the copies' ids in the order
   * the source named its files. A column whose files are all gone maps to an
   * empty list, which the caller stores as no value.
   */
  values: Map<string, string[]>;
  copiedFiles: CopiedCellFile[];
}

/**
 * A stored value as the copy stores it: a FILES value names the copies, an
 * empty one (every file already gone) is no value, anything else is as it was.
 */
export function copiedValue<T>(
  copies: ReadonlyMap<string, string[]>,
  value: { propertyId: string; jsonValue: T | null },
): T | string[] | undefined {
  const files = copies.get(value.propertyId);
  if (files !== undefined) return files.length === 0 ? undefined : files;
  return value.jsonValue ?? undefined;
}

/**
 * Copies the files of a row's FILES cells onto a new row (issue #316).
 *
 * A row made from a template (ADR-039) or duplicated (issue #244) used to name
 * the source row's files in its cells. A FILES value only ever names files
 * that hang on its own row (ADR-098), and that is what lets the sweep collect
 * a file once its cell drops it -- so a shared reference meant that taking a
 * file out of the template emptied every cell made from it. Each copy is now
 * an attachment of its own: a new row on the new page with the same
 * `propertyId`, and a new object the storage copies server-side, so the bytes
 * never pass through the API.
 *
 * How one file is copied, and what of it comes along, is `AttachmentCopyService`.
 */
@Injectable()
export class CellFileCopyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly settings: SettingsService,
    private readonly files: AttachmentCopyService,
  ) {}

  /**
   * Refuses copying the cell files of `rowIds` into their own workspace when
   * the copies would take it past its storage limit (issue #272, step 1c).
   * Asked by duplicating and by a template before the new page exists, so a
   * refusal leaves nothing half made. Counts every file marked as a cell's on
   * those rows; one a cell has already dropped and the sweep not yet
   * collected counts too, which errs on the side of the limit. `otherBytes`
   * is what the same request copies besides (`PageFileCopyService`), so both
   * are weighed together.
   */
  async assertRoomForRows(
    workspaceId: string,
    rowIds: readonly string[],
    otherBytes = 0,
  ): Promise<void> {
    const sum = await this.prisma.attachment.aggregate({
      where: {
        workspaceId,
        documentId: { in: [...rowIds] },
        propertyId: { not: null },
        deletedAt: null,
        conversationId: null,
      },
      _sum: { byteSize: true, previewByteSize: true },
    });
    const bytes = otherBytes + (sum._sum.byteSize ?? 0) + (sum._sum.previewByteSize ?? 0);
    if (bytes > 0) await assertStorageRoom(this.prisma, this.settings, workspaceId, bytes);
  }

  /**
   * Copies every file the FILES values among `values` name onto `targetRowId`.
   * Values of other columns are not touched and not in the answer. A file the
   * source names that is already gone is left out of the copy, as its cell
   * already shows it as gone.
   *
   * A failed copy of an object removes that copy's row and rethrows; copies
   * made before it hang on the new row unnamed by any cell, and the daily
   * sweep collects them like any upload whose value write never happened.
   */
  async copy(input: {
    values: readonly CopyableValue[];
    targetRowId: string;
    workspaceId: string;
    userId: string;
    correlationId: string;
  }): Promise<CellFileCopies> {
    const result: CellFileCopies = { values: new Map(), copiedFiles: [] };
    const named = input.values
      .filter((value) => Array.isArray(value.jsonValue))
      .map((value) => ({
        propertyId: value.propertyId,
        ids: [
          ...new Set(
            (value.jsonValue as unknown[]).filter((id): id is string => typeof id === 'string'),
          ),
        ],
      }))
      .filter((value) => value.ids.length > 0);
    if (named.length === 0) return result;

    const filesColumns = new Set(
      (
        await this.prisma.databaseProperty.findMany({
          where: { id: { in: named.map((value) => value.propertyId) }, type: 'FILES' },
          select: { id: true },
        })
      ).map((property) => property.id),
    );
    const cells = named.filter((value) => filesColumns.has(value.propertyId));
    if (cells.length === 0) return result;

    const sources = new Map(
      (
        await this.prisma.attachment.findMany({
          where: {
            id: { in: cells.flatMap((cell) => cell.ids) },
            workspaceId: input.workspaceId,
            deletedAt: null,
            conversationId: null,
          },
        })
      ).map((row) => [row.id, row] as const),
    );

    // The whole copy against the workspace's storage limit before the first
    // object (issue #272, step 1c): a refusal halfway would leave a row with
    // some of its files.
    const bytes = cells
      .flatMap((cell) => cell.ids.map((id) => sources.get(id)))
      .reduce(
        (total, source) =>
          source === undefined ? total : total + source.byteSize + (source.previewByteSize ?? 0),
        0,
      );
    if (bytes > 0) await assertStorageRoom(this.prisma, this.settings, input.workspaceId, bytes);

    let anyText = false;
    for (const cell of cells) {
      const copies: string[] = [];
      for (const id of cell.ids) {
        const source = sources.get(id);
        if (source === undefined) continue;
        const copy = await this.files.copyOne({
          source,
          propertyId: cell.propertyId,
          documentId: input.targetRowId,
          workspaceId: input.workspaceId,
          userId: input.userId,
          correlationId: input.correlationId,
        });
        if (copy.hasText) anyText = true;
        if (copy.unread) await this.files.read(copy.id, input);
        copies.push(copy.id);
        result.copiedFiles.push({
          rowId: input.targetRowId,
          propertyId: cell.propertyId,
          sourceAttachmentId: source.id,
          attachmentId: copy.id,
        });
      }
      result.values.set(cell.propertyId, copies);
    }

    // An attachment's text is part of its page's search projection (ADR-050),
    // and the new row was indexed when it was created, before its files were.
    if (anyText) {
      await this.queues.enqueue(QUEUE_NAMES.searchIndexing, {
        correlationId: input.correlationId,
        documentId: input.targetRowId,
        workspaceId: input.workspaceId,
        reason: 'attachment_text',
      });
    }

    this.logger.info('Cell files copied onto a new row', {
      rowId: input.targetRowId,
      workspaceId: input.workspaceId,
      copied: result.copiedFiles.length,
      correlationId: input.correlationId,
    });
    return result;
  }
}
