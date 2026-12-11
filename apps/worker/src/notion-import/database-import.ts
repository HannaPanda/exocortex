import {
  DATABASE_OPTION_COLORS,
  type DatabaseProperty,
  databasePropertyListResponseSchema,
  databasePropertySchema,
  type DatabaseRowPropertyValue,
  databaseRowSchema,
  documentSummarySchema,
  markdownImportResponseSchema,
} from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import {
  cellValue,
  matchRowPages,
  type NotionColumn,
  type NotionTable,
  readNotionTable,
  type RowPage,
  splitRowPage,
} from './notion-database';

/**
 * Brings a Notion database across (issue #390, stage 2): the CSV becomes a
 * `COLLECTION` (ADR-011) with a typed column per CSV column, and every row a
 * page under it with its values and its own text. Everything goes through the
 * ordinary routes as the importer, the same ones `exo_database_create` and
 * `exo_database_row_create` take.
 *
 * A database is resumable like a page: the collection's id is recorded the
 * moment it exists, columns are found again by name, and a row records its
 * page before its values are written, so a run that stops in between goes on
 * without a second database or a second row.
 */

export interface DatabaseImportIo {
  api: ExocortexApiClient;
  /** One paced API write (ADR-115). */
  write: <T>(call: () => Promise<T>) => Promise<T>;
  workspaceId: string;
  /** A file of the archive as text, or null when it is not there. */
  readText: (path: string) => Promise<string | null>;
}

interface BoundColumn {
  column: NotionColumn;
  /** Null when the database has no unambiguous column of this name and type. */
  propertyId: string | null;
  optionIds: Map<string, string>;
}

export interface DatabaseContext {
  collectionId: string;
  table: NotionTable;
  columns: BoundColumn[];
  columnNames: Set<string>;
  /** Which CSV row each row page's entry is. */
  rowOf: Map<string, number>;
  /** CSV rows no page claimed: Notion wrote no page for them. */
  unmatched: number[];
}

export interface RowPageEntry {
  id: string;
  path: string;
  title: string;
}

const MAX_TITLE = 300;
const COLOR_COUNT = DATABASE_OPTION_COLORS.length;

/** `X.csv` has the current view's rows; `X_all.csv`, where Notion wrote one, has every row. */
export function fullTablePath(path: string, exists: (path: string) => boolean): string {
  if (!path.endsWith('.csv') || path.endsWith('_all.csv')) return path;
  const all = `${path.slice(0, -'.csv'.length)}_all.csv`;
  return exists(all) ? all : path;
}

/** Creates the collection under `parentId`; the caller records its id at once. */
export async function createCollection(
  io: DatabaseImportIo,
  title: string,
  parentId: string,
): Promise<string> {
  const document = await io.write(() =>
    io.api.request({
      method: 'POST',
      path: `/api/workspaces/${io.workspaceId}/documents`,
      body: { title: title.slice(0, MAX_TITLE) || 'Notion', parentId, type: 'COLLECTION' },
      responseSchema: documentSummarySchema,
    }),
  );
  return document.id;
}

function columnRequest(column: NotionColumn): Record<string, unknown> {
  const options = column.options.map((label, index) => ({
    label,
    color: DATABASE_OPTION_COLORS[index % COLOR_COUNT] ?? 'gray',
  }));
  if (column.type === 'SELECT' || column.type === 'MULTI_SELECT') {
    return { type: column.type, name: column.name, options };
  }
  if (column.type === 'DATE') {
    return {
      type: 'DATE',
      name: column.name,
      // Notion writes a time of day without a zone; this deployment's readers are in Berlin.
      config: {
        includeTime: column.includeTime,
        isRange: column.isRange,
        timeZone: column.includeTime ? 'Europe/Berlin' : null,
      },
    };
  }
  return { type: column.type, name: column.name };
}

/**
 * The columns of the collection, bound to the CSV's. A column is found again
 * by its name; one name standing for several columns, or for a column of
 * another type, is not guessed at (issue #383): its values are left out.
 */
async function bindColumns(
  io: DatabaseImportIo,
  collectionId: string,
  table: NotionTable,
): Promise<BoundColumn[]> {
  const { properties } = await io.api.request({
    method: 'GET',
    path: `/api/documents/${collectionId}/properties`,
    responseSchema: databasePropertyListResponseSchema,
  });
  const bound: BoundColumn[] = [];
  for (const column of table.columns) {
    const named = properties.filter(
      (property) => property.name.trim().toLowerCase() === column.name.toLowerCase(),
    );
    let property: DatabaseProperty | null = null;
    if (named.length === 0) {
      property = await io.write(() =>
        io.api.request({
          method: 'POST',
          path: `/api/documents/${collectionId}/properties`,
          body: columnRequest(column),
          responseSchema: databasePropertySchema,
        }),
      );
    } else if (named.length === 1 && named[0]?.type === column.type) {
      property = named[0];
    }
    bound.push({
      column,
      propertyId: property?.id ?? null,
      optionIds: new Map(property?.options.map((option) => [option.label, option.id]) ?? []),
    });
  }
  return bound;
}

/**
 * Reads the table, binds its columns and decides which CSV row each row page
 * is. Reading every row page here costs one range read each; it is what
 * makes the match independent of the order the rows are imported in.
 */
export async function loadDatabase(
  io: DatabaseImportIo,
  input: { tablePath: string; collectionId: string; rowPages: readonly RowPageEntry[] },
): Promise<DatabaseContext> {
  const text = await io.readText(input.tablePath);
  if (text === null) throw new Error('The database table is not in the archive');
  const table = readNotionTable(text);
  const columnNames = new Set(table.columns.map((column) => column.name));
  columnNames.add(table.titleName);
  const pages: { key: string; title: string; properties: Map<string, string> }[] = [];
  for (const page of input.rowPages) {
    const markdown = await io.readText(page.path).catch(() => null);
    const split =
      markdown === null
        ? { title: page.title, properties: new Map<string, string>() }
        : splitRowPage(markdown, page.title, columnNames);
    pages.push({ key: page.id, title: split.title, properties: split.properties });
  }
  const { rowOf, unmatched } = matchRowPages(table, pages);
  const columns = await bindColumns(io, input.collectionId, table);
  return { collectionId: input.collectionId, table, columns, columnNames, rowOf, unmatched };
}

/** The values of one CSV row, for the columns that could be bound. */
export function rowValues(
  context: DatabaseContext,
  rowIndex: number | undefined,
): DatabaseRowPropertyValue[] {
  if (rowIndex === undefined) return [];
  const cells = context.table.rows[rowIndex]?.cells ?? [];
  const values: DatabaseRowPropertyValue[] = [];
  for (const { column, propertyId, optionIds } of context.columns) {
    if (propertyId === null) continue;
    const value = cellValue(column, cells[column.index] ?? '', optionIds);
    if (value !== undefined) values.push({ propertyId, value });
  }
  return values;
}

/** The CSV rows Notion wrote no page for, as rows without text. */
export async function createRowsWithoutPages(
  io: DatabaseImportIo,
  context: DatabaseContext,
): Promise<void> {
  for (const index of context.unmatched) {
    const title = (context.table.rows[index]?.title ?? '').slice(0, MAX_TITLE);
    await io.write(() =>
      io.api.request({
        method: 'POST',
        path: `/api/documents/${context.collectionId}/rows`,
        body: { ...(title === '' ? {} : { title }), values: rowValues(context, index) },
        responseSchema: databaseRowSchema,
      }),
    );
  }
}

/**
 * One row page: its text through the Markdown import, under the collection,
 * then its values. `recordPage` keeps the page's id before the values are
 * written, so a failed write is retried on the same page.
 */
export async function importRow(
  io: DatabaseImportIo,
  context: DatabaseContext,
  input: {
    entry: RowPageEntry;
    existingDocumentId: string | null;
    markdown: string;
    recordPage: (documentId: string) => Promise<void>;
  },
): Promise<string> {
  const page: RowPage = splitRowPage(input.markdown, input.entry.title, context.columnNames);
  const title = page.title.slice(0, MAX_TITLE);
  const values = rowValues(context, context.rowOf.get(input.entry.id));

  if (input.existingDocumentId === null && page.body === '') {
    const row = await io.write(() =>
      io.api.request({
        method: 'POST',
        path: `/api/documents/${context.collectionId}/rows`,
        body: { ...(title === '' ? {} : { title }), values },
        responseSchema: databaseRowSchema,
      }),
    );
    return row.document.id;
  }

  let documentId = input.existingDocumentId;
  if (documentId === null) {
    const imported = await io.write(() =>
      io.api.request({
        method: 'POST',
        path: `/api/workspaces/${io.workspaceId}/import/markdown`,
        body: {
          markdown: page.body,
          parentId: context.collectionId,
          ...(title === '' ? {} : { title }),
        },
        responseSchema: markdownImportResponseSchema,
      }),
    );
    documentId = imported.document.id;
    await input.recordPage(documentId);
  }
  if (values.length > 0) {
    const target = documentId;
    await io.write(() =>
      io.api.request({
        method: 'PATCH',
        path: `/api/documents/${target}/values`,
        body: { values },
        responseSchema: databaseRowSchema,
      }),
    );
  }
  return documentId;
}
