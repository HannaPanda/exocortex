import { documentSummarySchema, markdownImportResponseSchema } from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { type Adopter } from './claims';
import {
  createCollection,
  createRowsWithoutPages,
  type DatabaseContext,
  type DatabaseImportIo,
  fullTablePath,
  importRow,
  loadDatabase,
} from './database-import';
import { type LocatedEntry } from './export-parts';
import { splitRowPage } from './notion-database';
import { leadingHeading, normalizeNotionMarkdown } from './notion-export';
import { hasExportReferences } from './notion-links';
import {
  DatabaseMissing,
  EntryMissing,
  EntryTooLarge,
  MAX_MARKDOWN_CHARS,
  MAX_PAGE_BYTES,
  MAX_TITLE,
  type RunEntry,
} from './run-support';
import { readZipEntry } from './zip-reader';

/**
 * The first step of each kind of entry (issue #390): a page or folder, a
 * database and its rows. Files are `file-import.ts`; the second step, which
 * points links at what they became, is `link-step.ts`.
 */

export /** The step that creates what an entry becomes; a later step only points things at it. */
const FIRST_STEPS = new Set(['page', 'row', 'database', 'file']);

export interface FirstStep {
  documentId: string;
  attachmentId: string | null;
  /** The step just finished; null when the entry was done already. */
  step: string | null;
  /** Whether links, files or relations are left for the second step. */
  owesLinks: boolean;
}

/**
 * Which imported database a relation column points at: the database entry
 * most of the pages it names are rows of, if that database is to be imported
 * at all. Rows are found by their Notion id.
 */
export function relationTargetFinder(
  entries: readonly RunEntry[],
): (notionIds: readonly string[]) => string | null {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const databaseOfRow = new Map<string, RunEntry>();
  for (const entry of entries) {
    if (entry.kind !== 'PAGE' || entry.notionId === null || entry.parentId === null) continue;
    const parent = byId.get(entry.parentId);
    if (parent?.kind === 'DATABASE') databaseOfRow.set(entry.notionId, parent);
  }
  return (notionIds) => {
    const votes = new Map<string, number>();
    for (const id of notionIds) {
      const database = databaseOfRow.get(id);
      if (database === undefined) continue;
      if (database.status !== 'PENDING' && database.status !== 'IMPORTED') continue;
      votes.set(database.id, (votes.get(database.id) ?? 0) + 1);
    }
    let best: string | null = null;
    let bestVotes = 0;
    for (const [id, count] of votes) {
      if (count > bestVotes) {
        best = id;
        bestVotes = count;
      }
    }
    return best;
  };
}

/**
 * The two steps of a database (issue #390, stage 2), over the run's state.
 * A database's context (its table, columns and which row each page is) is
 * built once per run, by whichever comes first: the database itself, or one
 * of its rows that a retry reopened.
 */
export function databaseSteps(input: {
  io: DatabaseImportIo;
  entries: readonly RunEntry[];
  hasPath: (path: string) => boolean;
  documentOf: ReadonlyMap<string, string | null>;
  placeUnder: (entry: RunEntry) => string;
  recordPage: (entryId: string, documentId: string) => Promise<void>;
  relationTarget: (notionIds: readonly string[]) => string | null;
  adopter: Adopter;
}) {
  const { io, documentOf } = input;
  const contexts = new Map<string, DatabaseContext>();
  const contextOf = async (database: RunEntry, collectionId: string): Promise<DatabaseContext> => {
    const known = contexts.get(database.id);
    if (known !== undefined) return known;
    const context = await loadDatabase(io, {
      tablePath: fullTablePath(database.path, input.hasPath),
      collectionId,
      rowPages: input.entries.filter(
        (entry) => entry.parentId === database.id && entry.kind === 'PAGE',
      ),
      relationTarget: input.relationTarget,
    });
    contexts.set(database.id, context);
    return context;
  };

  /** The collection, its columns, and the rows Notion wrote no page for. */
  const importDatabase = async (entry: RunEntry): Promise<string> => {
    let collectionId = documentOf.get(entry.id) ?? null;
    if (collectionId === null) {
      const parentId = input.placeUnder(entry);
      collectionId =
        (await input.adopter.page(entry.claimedAt, parentId, entry.title.slice(0, MAX_TITLE))) ??
        (await createCollection(io, entry.title, parentId));
      await input.recordPage(entry.id, collectionId);
    }
    await createRowsWithoutPages(
      io,
      await contextOf(entry, collectionId),
      await input.adopter.unownedRows(entry.claimedAt, collectionId),
    );
    return collectionId;
  };

  /** Whether a database has relation columns its second step creates. */
  const relationsOwed = (entry: RunEntry): boolean =>
    (contexts.get(entry.id)?.table.relationTargets?.size ?? 0) > 0;

  /** A row's page under the collection, with the CSV's values. */
  const importDatabaseRow = async (
    entry: RunEntry,
    database: RunEntry,
  ): Promise<{ documentId: string; references: boolean }> => {
    const collectionId = documentOf.get(database.id) ?? null;
    if (collectionId === null) throw new DatabaseMissing();
    const context = await contextOf(database, collectionId);
    const raw = await io.readText(entry.path, { raw: true });
    if (raw === null) throw new EntryMissing();
    const markdown = normalizeNotionMarkdown(raw);
    if (markdown.length > MAX_MARKDOWN_CHARS) throw new EntryTooLarge();
    const documentId = await importRow(io, context, {
      entry,
      existingDocumentId: documentOf.get(entry.id) ?? null,
      markdown,
      recordPage: (id) => input.recordPage(entry.id, id),
      adopt: (title) => input.adopter.page(entry.claimedAt, collectionId, title),
    });
    const { body } = splitRowPage(raw, entry.title, context.columnNames);
    return { documentId, references: hasExportReferences(body) };
  };

  return { importDatabase, importDatabaseRow, relationsOwed };
}

export async function importEntry(input: {
  entry: RunEntry;
  parentId: string;
  workspaceId: string;
  api: ExocortexApiClient;
  write: <T>(call: () => Promise<T>) => Promise<T>;
  located: LocatedEntry | undefined;
  /** The page an earlier run created for this entry before it died (stage 4), if any. */
  adopt: (title: string) => Promise<string | null>;
}): Promise<{ documentId: string; references: boolean }> {
  const { entry, api, write } = input;
  const createEmpty = async (title: string): Promise<string> => {
    const adopted = await input.adopt(title.slice(0, MAX_TITLE) || 'Notion');
    if (adopted !== null) return adopted;
    const document = await write(() =>
      api.request({
        method: 'POST',
        path: `/api/workspaces/${input.workspaceId}/documents`,
        body: { title: title.slice(0, MAX_TITLE) || 'Notion', parentId: input.parentId },
        responseSchema: documentSummarySchema,
      }),
    );
    return document.id;
  };

  if (entry.kind === 'FOLDER') {
    return { documentId: await createEmpty(entry.title), references: false };
  }

  if (input.located === undefined) throw new EntryMissing();
  const bytes = await readZipEntry(input.located.source, input.located.entry, {
    maxBytes: MAX_PAGE_BYTES,
  });
  const raw = bytes.toString('utf8');
  const references = hasExportReferences(raw);
  const markdown = normalizeNotionMarkdown(raw);
  if (markdown.length > MAX_MARKDOWN_CHARS) throw new EntryTooLarge();
  const heading = leadingHeading(markdown);
  const title = (heading ?? entry.title).slice(0, MAX_TITLE);
  // A page with nothing but its heading has no body to import.
  const body = heading === null ? markdown : markdown.replace(/^\s*#[^\n]*\n?/, '');
  if (body.trim() === '') return { documentId: await createEmpty(title), references: false };

  const adopted = await input.adopt(title);
  if (adopted !== null) return { documentId: adopted, references };
  const imported = await write(() =>
    api.request({
      method: 'POST',
      path: `/api/workspaces/${input.workspaceId}/import/markdown`,
      body: { markdown: body, parentId: input.parentId, title },
      responseSchema: markdownImportResponseSchema,
    }),
  );
  return { documentId: imported.document.id, references };
}
