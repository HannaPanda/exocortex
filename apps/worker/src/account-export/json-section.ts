import { type PrismaClient } from '@exocortex/database';

import { type ExportAccess } from './personal-records';
import { type JsonRecord, type PageEntry } from './records';

/**
 * How a large category reaches the archive without the worker holding all
 * of it twice (issue #150, stage 4).
 *
 * The rows of one category are read in batches of `EXPORT_BATCH_SIZE` by
 * cursor, each batch is turned into records and serialised at once, and only
 * the serialised text is kept. So the worker never holds more than one batch
 * of database rows, and the archive's byte budget is checked as the text
 * grows rather than after a category of unbounded size has been read whole.
 */

/** Rows per database round trip. Small enough for any row, large enough to be quick. */
export const EXPORT_BATCH_SIZE = 500;

/**
 * Reads every row of a query in batches, ordered by id.
 *
 * `page` is handed the id of the last row of the previous batch (or
 * `undefined` for the first) and must answer at most `EXPORT_BATCH_SIZE`
 * rows ordered by id ascending after it. A batch shorter than the size is the
 * last one.
 */
export async function* readInBatches<Row>(
  page: (after: string | undefined) => Promise<Row[]>,
  key: (row: Row) => string = (row) => (row as { id: string }).id,
): AsyncGenerator<Row[]> {
  let after: string | undefined;
  for (;;) {
    const rows = await page(after);
    if (rows.length > 0) yield rows;
    const last = rows.at(-1);
    if (rows.length < EXPORT_BATCH_SIZE || last === undefined) return;
    after = key(last);
  }
}

/** `items` in slices of `size`, for an `IN` list that must not grow without bound. */
export function* chunks<T>(items: readonly T[], size = EXPORT_BATCH_SIZE): Generator<T[]> {
  for (let start = 0; start < items.length; start += size) {
    yield items.slice(start, start + size);
  }
}

/** The Prisma arguments of one batch after the row `after`: ordered by id, cut by cursor. */
export function batchArgs(after: string | undefined): {
  orderBy: { id: 'asc' };
  take: number;
  cursor?: { id: string };
  skip?: number;
} {
  const window = { orderBy: { id: 'asc' as const }, take: EXPORT_BATCH_SIZE };
  return after === undefined ? window : { ...window, cursor: { id: after }, skip: 1 };
}

/**
 * A JSON array written record by record. `budget` is told every byte as it
 * is written, and throws when the archive would grow past its limit, so a
 * category that would break the limit stops the export before it is read to
 * its end.
 */
export class JsonArrayWriter {
  private readonly parts: string[] = [];
  private written = 0;

  constructor(private readonly budget: (bytes: number) => void) {}

  get count(): number {
    return this.written;
  }

  push(record: JsonRecord): void {
    const text = indent(JSON.stringify(record, null, 2));
    this.budget(Buffer.byteLength(text, 'utf8') + 2);
    this.parts.push(text);
    this.written += 1;
  }

  /** The array as the bytes of a file, `[]` when nothing was written. */
  toBuffer(): Buffer {
    if (this.parts.length === 0) return Buffer.from('[]\n', 'utf8');
    return Buffer.from(`[\n${this.parts.join(',\n')}\n]\n`, 'utf8');
  }
}

const indent = (text: string): string => text.replace(/^/gmu, '  ');

/** What every further section of an export is read with (`collect-more.ts`, `collect-work.ts`). */
export interface FurtherSectionsInput {
  prisma: PrismaClient;
  userId: string;
  access: ExportAccess;
  /** The pages the archive carries as Markdown, which decides which databases and rows come along. */
  pages: readonly PageEntry[];
  /** Told every byte as it is written; throws past the archive's limit. */
  budget: (bytes: number) => void;
}

/** Every batch of `page`, each row turned into a record and written. */
export async function writeAll<Row>(
  out: JsonArrayWriter,
  page: (after: string | undefined) => Promise<Row[]>,
  toRecord: (row: Row) => JsonRecord,
  key?: (row: Row) => string,
): Promise<void> {
  for await (const rows of readInBatches(page, key)) {
    for (const row of rows) out.push(toRecord(row));
  }
}
