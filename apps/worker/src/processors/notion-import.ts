import { randomUUID } from 'node:crypto';

import {
  documentSummarySchema,
  markdownImportResponseSchema,
  type NotionImportErrorCode,
  type QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import {
  createCollection,
  createRowsWithoutPages,
  type DatabaseContext,
  type DatabaseImportIo,
  fullTablePath,
  importRow,
  loadDatabase,
} from '../notion-import/database-import';
import {
  buildExportTree,
  type ExportNode,
  leadingHeading,
  normalizeNotionMarkdown,
  subtreeTotals,
} from '../notion-import/notion-export';
import {
  readZipDirectory,
  readZipEntry,
  type ZipEntry,
  ZipError,
  type ZipSource,
} from '../notion-import/zip-reader';

export interface NotionImportDependencies {
  prisma: PrismaClient;
  storage: ObjectStorage;
  /** The API as the person who started the import; null without a service-token secret. */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  /** Waits between two API writes; a test passes a no-op. */
  sleep?: (milliseconds: number) => Promise<void>;
}

/** The archive's directory is held in memory; 64 MiB is about 400 000 files. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
/** What one page may inflate to; the Markdown import takes two million characters. */
const MAX_PAGE_BYTES = 6 * 1024 * 1024;
/** What a database's CSV may inflate to; it is parsed in memory as a whole. */
const MAX_TABLE_BYTES = 32 * 1024 * 1024;
const MAX_MARKDOWN_CHARS = 2_000_000;
const INSERT_BATCH = 1_000;
/**
 * The API allows 300 requests a minute from one address, and the worker
 * shares loopback with every AI run's tool calls. 400 ms between two writes
 * keeps an import at 150 a minute, half the budget.
 */
const WRITE_SPACING_MS = 400;
const RATE_LIMIT_PAUSE_MS = 20_000;
const RATE_LIMIT_ATTEMPTS = 5;
/** How often a run re-reads whether somebody asked it to stop. */
const CANCEL_CHECK_MS = 2_000;
const MAX_TITLE = 300;
const MAX_ERROR_DETAIL = 500;

const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

class ImportStop extends Error {
  constructor(readonly code: NotionImportErrorCode) {
    super(code);
  }
}

/**
 * Reads a Notion export and brings its pages across (issue #390, ADR-115).
 *
 * Two kinds of job on one queue. `analyze` reads the archive's directory by
 * ranges from the storage and writes one entry per page, database, folder,
 * file and inner archive: the preview. `run` walks the entries the API left
 * `PENDING` in tree order and creates each page through the REST API as the
 * person who started the import (ADR-014), the same Markdown import a single
 * file takes, so the canonical Yjs state is built where it always is.
 *
 * Nothing throws for one page: an entry that fails records why and the run
 * goes on. Only what stops everything (the file gone, the archive unreadable,
 * the target refused) ends the import as `FAILED`. A run that dies with the
 * worker is redelivered as a stalled job and continues, because every entry
 * that is done says so.
 */
export function createNotionImportProcessor(dependencies: NotionImportDependencies) {
  return async ({
    payload,
    logger,
  }: JobContext<typeof QUEUE_NAMES.notionImport>): Promise<void> => {
    const log = logger.child({ notionImportId: payload.importId, kind: payload.kind });
    try {
      if (payload.kind === 'analyze') await analyze(dependencies, payload.importId, log);
      else await run(dependencies, payload.importId, log);
    } catch (error) {
      const code: NotionImportErrorCode = error instanceof ImportStop ? error.code : 'internal';
      if (!(error instanceof ImportStop)) log.error('Notion import stopped unexpectedly', error);
      await dependencies.prisma.notionImport.updateMany({
        where: { id: payload.importId, status: { in: ['ANALYZING', 'QUEUED', 'RUNNING'] } },
        data: { status: 'FAILED', errorCode: code, finishedAt: new Date() },
      });
    }
  };
}

async function openSource(
  dependencies: NotionImportDependencies,
  attachmentId: string | null,
): Promise<ZipSource> {
  if (attachmentId === null) throw new ImportStop('source_missing');
  const attachment = await dependencies.prisma.attachment.findUnique({
    where: { id: attachmentId },
    select: { storageKey: true, byteSize: true, deletedAt: true },
  });
  if (attachment === null || attachment.deletedAt !== null) throw new ImportStop('source_missing');
  const { storageKey } = attachment;
  return {
    size: attachment.byteSize,
    read: (start, length) =>
      dependencies.storage.readObjectRange({ key: storageKey, start, length }),
  };
}

async function readDirectory(source: ZipSource): Promise<ZipEntry[]> {
  try {
    return await readZipDirectory(source, { maxDirectoryBytes: MAX_DIRECTORY_BYTES });
  } catch (error) {
    if (error instanceof ZipError) {
      throw new ImportStop(
        error.code === 'directory_too_large' ? 'archive_directory_too_large' : 'archive_unreadable',
      );
    }
    throw error;
  }
}

interface EntryRow {
  id: string;
  importId: string;
  parentId: string | null;
  position: number;
  kind: ExportNode['kind'];
  path: string;
  title: string;
  notionId: string | null;
  byteSize: number;
  subtreeBytes: number;
  subtreePages: number;
  subtreeDatabases: number;
  subtreeFiles: number;
  childCount: number;
}

function flatten(importId: string, nodes: readonly ExportNode[]): EntryRow[] {
  const rows: EntryRow[] = [];
  // Parents before children, so every batch inserts after the rows it points at.
  const queue: { node: ExportNode; parentId: string | null; position: number }[] = nodes.map(
    (node, position) => ({ node, parentId: null, position }),
  );
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index];
    if (item === undefined) continue;
    const id = randomUUID();
    const totals = subtreeTotals(item.node);
    rows.push({
      id,
      importId,
      parentId: item.parentId,
      position: item.position,
      kind: item.node.kind,
      path: item.node.path,
      title: item.node.title.slice(0, MAX_TITLE),
      notionId: item.node.notionId,
      byteSize: item.node.byteSize,
      subtreeBytes: totals.bytes,
      subtreePages: totals.pages,
      subtreeDatabases: totals.databases,
      subtreeFiles: totals.files,
      childCount: item.node.children.length,
    });
    item.node.children.forEach((child, position) => {
      queue.push({ node: child, parentId: id, position });
    });
  }
  return rows;
}

async function analyze(
  dependencies: NotionImportDependencies,
  importId: string,
  logger: Logger,
): Promise<void> {
  const { prisma } = dependencies;
  const current = await prisma.notionImport.findUnique({
    where: { id: importId },
    select: { status: true, sourceAttachmentId: true },
  });
  if (current?.status !== 'ANALYZING') return;

  const source = await openSource(dependencies, current.sourceAttachmentId);
  const directory = await readDirectory(source);
  const tree = buildExportTree(
    directory
      .filter((entry) => !entry.isDirectory)
      .map((entry) => ({ name: entry.name, size: entry.uncompressedSize })),
  );
  const rows = flatten(importId, tree);
  const count = (kind: ExportNode['kind']): number =>
    rows.filter((row) => row.kind === kind).length;
  if (count('PAGE') + count('DATABASE') === 0) throw new ImportStop('archive_empty');

  await prisma.notionImportEntry.deleteMany({ where: { importId } });
  for (let start = 0; start < rows.length; start += INSERT_BATCH) {
    await prisma.notionImportEntry.createMany({ data: rows.slice(start, start + INSERT_BATCH) });
  }
  const totalBytes = tree.reduce((sum, node) => sum + subtreeTotals(node).bytes, 0);
  const updated = await prisma.notionImport.updateMany({
    where: { id: importId, status: 'ANALYZING' },
    data: {
      status: 'READY',
      analyzedAt: new Date(),
      totalPages: count('PAGE'),
      totalDatabases: count('DATABASE'),
      totalFolders: count('FOLDER'),
      totalFiles: count('FILE'),
      totalArchives: count('ARCHIVE'),
      totalBytes,
    },
  });
  // Cancelled while the directory was read: the entries are of no use.
  if (updated.count === 0) await prisma.notionImportEntry.deleteMany({ where: { importId } });
  logger.info('Notion export analysed', { entries: rows.length, totalBytes });
}

interface RunEntry {
  id: string;
  parentId: string | null;
  position: number;
  kind: ExportNode['kind'];
  path: string;
  title: string;
  status: string;
  documentId: string | null;
}

/** The entries in the order a reader meets them: each parent before its children. */
function treeOrder(entries: readonly RunEntry[]): RunEntry[] {
  const children = new Map<string | null, RunEntry[]>();
  for (const entry of entries) {
    const list = children.get(entry.parentId) ?? [];
    list.push(entry);
    children.set(entry.parentId, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.position - b.position);
  const ordered: RunEntry[] = [];
  const stack = [...(children.get(null) ?? [])].reverse();
  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    ordered.push(entry);
    stack.push(...[...(children.get(entry.id) ?? [])].reverse());
  }
  return ordered;
}

function isAccessRefusal(error: unknown): boolean {
  return error instanceof ExocortexApiError && (error.status === 401 || error.status === 403);
}

async function run(
  dependencies: NotionImportDependencies,
  importId: string,
  logger: Logger,
): Promise<void> {
  const { prisma } = dependencies;
  const sleep = dependencies.sleep ?? defaultSleep;
  const current = await prisma.notionImport.findUnique({ where: { id: importId } });
  // RUNNING as well: a stalled job redelivered after the worker died goes on.
  if (current === null || (current.status !== 'QUEUED' && current.status !== 'RUNNING')) return;
  if (dependencies.apiClientFor === null) throw new ImportStop('internal');
  const api = dependencies.apiClientFor(current.createdById);

  await prisma.notionImport.update({
    where: { id: importId },
    data: { status: 'RUNNING', startedAt: current.startedAt ?? new Date(), errorCode: null },
  });

  const source = await openSource(dependencies, current.sourceAttachmentId);
  const byPath = new Map((await readDirectory(source)).map((entry) => [entry.name, entry]));

  /** One write through the API, paced, and patient with the rate limit. */
  const write = async <T>(call: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt += 1) {
      await sleep(WRITE_SPACING_MS);
      try {
        return await call();
      } catch (error) {
        const limited = error instanceof ExocortexApiError && error.status === 429;
        if (!limited || attempt >= RATE_LIMIT_ATTEMPTS) throw error;
        await sleep(RATE_LIMIT_PAUSE_MS);
      }
    }
  };

  let rootId = current.rootDocumentId;
  if (rootId === null) {
    try {
      const root = await write(() =>
        api.request({
          method: 'POST',
          path: `/api/workspaces/${current.workspaceId}/documents`,
          body: {
            title: (current.rootTitle ?? 'Notion-Import').slice(0, MAX_TITLE),
            parentId: current.targetDocumentId,
          },
          responseSchema: documentSummarySchema,
        }),
      );
      rootId = root.id;
      await prisma.notionImport.update({
        where: { id: importId },
        data: { rootDocumentId: rootId },
      });
    } catch (error) {
      if (error instanceof ExocortexApiError) throw new ImportStop('target_unavailable');
      throw error;
    }
  }

  const entries = treeOrder(
    await prisma.notionImportEntry.findMany({
      where: { importId },
      select: {
        id: true,
        parentId: true,
        position: true,
        kind: true,
        path: true,
        title: true,
        status: true,
        documentId: true,
      },
    }),
  );
  const documentOf = new Map<string, string | null>(
    entries.map((entry) => [entry.id, entry.documentId]),
  );
  const parentOf = new Map(entries.map((entry) => [entry.id, entry.parentId]));
  /** The page an entry goes under: its nearest ancestor that became one, else the root. */
  const placeUnder = (entry: RunEntry): string => {
    let parent = entry.parentId;
    while (parent !== null) {
      const document = documentOf.get(parent);
      if (document !== null && document !== undefined) return document;
      parent = parentOf.get(parent) ?? null;
    }
    return rootId;
  };

  /** Keeps a page's id on its entry the moment it exists, before the entry is done. */
  const recordPage = async (entryId: string, documentId: string): Promise<void> => {
    documentOf.set(entryId, documentId);
    await prisma.notionImportEntry.update({ where: { id: entryId }, data: { documentId } });
  };
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const { importDatabase, importDatabaseRow } = databaseSteps({
    io: {
      api,
      write,
      workspaceId: current.workspaceId,
      readText: (path) => readArchiveText(source, byPath.get(path)),
    },
    entries,
    hasPath: (path) => byPath.has(path),
    documentOf,
    placeUnder,
    recordPage,
  });

  /** Which step an entry takes: a database, one of its rows, or a page or folder. */
  const importAny = async (entry: RunEntry): Promise<{ documentId: string; step: string }> => {
    const parent = entry.parentId === null ? undefined : entryById.get(entry.parentId);
    if (entry.kind === 'DATABASE') {
      return { documentId: await importDatabase(entry), step: 'database' };
    }
    if (entry.kind === 'PAGE' && parent?.kind === 'DATABASE') {
      return { documentId: await importDatabaseRow(entry, parent), step: 'row' };
    }
    const documentId = await importEntry({
      entry,
      parentId: placeUnder(entry),
      workspaceId: current.workspaceId,
      api,
      write,
      source,
      zipEntry: byPath.get(entry.path),
    });
    return { documentId, step: 'page' };
  };

  let lastCancelCheck = Date.now();
  let refusals = 0;
  for (const entry of entries) {
    if (entry.status !== 'PENDING') continue;
    if (Date.now() - lastCancelCheck > CANCEL_CHECK_MS) {
      lastCancelCheck = Date.now();
      const state = await prisma.notionImport.findUnique({
        where: { id: importId },
        select: { cancelRequestedAt: true },
      });
      if (state === null) return;
      if (state.cancelRequestedAt !== null) {
        await prisma.notionImport.update({
          where: { id: importId },
          data: { status: 'CANCELLED', finishedAt: new Date() },
        });
        logger.info('Notion import cancelled');
        return;
      }
    }

    try {
      const { documentId, step } = await importAny(entry);
      documentOf.set(entry.id, documentId);
      refusals = 0;
      await prisma.$transaction([
        prisma.notionImportEntry.update({
          where: { id: entry.id },
          data: {
            status: 'IMPORTED',
            documentId,
            steps: { push: step },
            errorCode: null,
            errorDetail: null,
          },
        }),
        prisma.notionImport.update({
          where: { id: importId },
          data: { importedEntries: { increment: 1 } },
        }),
      ]);
    } catch (error) {
      if (isAccessRefusal(error)) {
        // The importer lost the right to write here; three in a row is not a page's fault.
        refusals += 1;
        if (refusals >= 3) throw new ImportStop('target_unavailable');
      }
      const { code, detail } = describeFailure(error);
      if (code === 'internal') logger.warn('Notion entry failed', { entryId: entry.id, detail });
      await prisma.$transaction([
        prisma.notionImportEntry.update({
          where: { id: entry.id },
          data: { status: 'FAILED', errorCode: code, errorDetail: detail },
        }),
        prisma.notionImport.update({
          where: { id: importId },
          data: { failedEntries: { increment: 1 } },
        }),
      ]);
    }
  }

  await prisma.notionImport.update({
    where: { id: importId },
    data: { status: 'COMPLETED', finishedAt: new Date() },
  });
  logger.info('Notion import finished');
}

/** A file of the archive as text: a CSV as it is, a page made fit for the Markdown import. */
async function readArchiveText(
  source: ZipSource,
  zipEntry: ZipEntry | undefined,
): Promise<string | null> {
  if (zipEntry === undefined) return null;
  const csv = zipEntry.name.toLowerCase().endsWith('.csv');
  const bytes = await readZipEntry(source, zipEntry, {
    maxBytes: csv ? MAX_TABLE_BYTES : MAX_PAGE_BYTES,
  });
  return csv ? bytes.toString('utf8') : normalizeNotionMarkdown(bytes.toString('utf8'));
}

/**
 * The two steps of a database (issue #390, stage 2), over the run's state.
 * A database's context (its table, columns and which row each page is) is
 * built once per run, by whichever comes first: the database itself, or one
 * of its rows that a retry reopened.
 */
function databaseSteps(input: {
  io: DatabaseImportIo;
  entries: readonly RunEntry[];
  hasPath: (path: string) => boolean;
  documentOf: ReadonlyMap<string, string | null>;
  placeUnder: (entry: RunEntry) => string;
  recordPage: (entryId: string, documentId: string) => Promise<void>;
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
    });
    contexts.set(database.id, context);
    return context;
  };

  /** The collection, its columns, and the rows Notion wrote no page for. */
  const importDatabase = async (entry: RunEntry): Promise<string> => {
    let collectionId = documentOf.get(entry.id) ?? null;
    if (collectionId === null) {
      collectionId = await createCollection(io, entry.title, input.placeUnder(entry));
      await input.recordPage(entry.id, collectionId);
    }
    await createRowsWithoutPages(io, await contextOf(entry, collectionId));
    return collectionId;
  };

  /** A row's page under the collection, with the CSV's values. */
  const importDatabaseRow = async (entry: RunEntry, database: RunEntry): Promise<string> => {
    const collectionId = documentOf.get(database.id) ?? null;
    if (collectionId === null) throw new DatabaseMissing();
    const context = await contextOf(database, collectionId);
    const markdown = await io.readText(entry.path);
    if (markdown === null) throw new EntryMissing();
    if (markdown.length > MAX_MARKDOWN_CHARS) throw new EntryTooLarge();
    return importRow(io, context, {
      entry,
      existingDocumentId: documentOf.get(entry.id) ?? null,
      markdown,
      recordPage: (documentId) => input.recordPage(entry.id, documentId),
    });
  };

  return { importDatabase, importDatabaseRow };
}

function describeFailure(error: unknown): { code: NotionImportErrorCode; detail: string | null } {
  if (error instanceof ZipError) {
    if (error.code === 'unsupported_compression') {
      return { code: 'entry_unsupported_compression', detail: null };
    }
    if (error.code === 'too_large') return { code: 'entry_too_large', detail: null };
    return { code: 'entry_unreadable', detail: error.message };
  }
  if (error instanceof EntryTooLarge) return { code: 'entry_too_large', detail: null };
  if (error instanceof DatabaseMissing) return { code: 'database_failed', detail: null };
  if (error instanceof EntryMissing)
    return { code: 'entry_unreadable', detail: 'not in the archive' };
  if (error instanceof ExocortexApiError) {
    return {
      code: 'entry_rejected',
      detail: `${error.code}: ${error.message}`.slice(0, MAX_ERROR_DETAIL),
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'internal', detail: message.slice(0, MAX_ERROR_DETAIL) };
}

class EntryTooLarge extends Error {}
class EntryMissing extends Error {}
class DatabaseMissing extends Error {}

async function importEntry(input: {
  entry: RunEntry;
  parentId: string;
  workspaceId: string;
  api: ExocortexApiClient;
  write: <T>(call: () => Promise<T>) => Promise<T>;
  source: ZipSource;
  zipEntry: ZipEntry | undefined;
}): Promise<string> {
  const { entry, api, write } = input;
  const createEmpty = async (title: string): Promise<string> => {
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

  if (entry.kind === 'FOLDER') return createEmpty(entry.title);

  if (input.zipEntry === undefined) throw new EntryMissing();
  const bytes = await readZipEntry(input.source, input.zipEntry, { maxBytes: MAX_PAGE_BYTES });
  const markdown = normalizeNotionMarkdown(bytes.toString('utf8'));
  if (markdown.length > MAX_MARKDOWN_CHARS) throw new EntryTooLarge();
  const heading = leadingHeading(markdown);
  const title = (heading ?? entry.title).slice(0, MAX_TITLE);
  // A page with nothing but its heading has no body to import.
  const body = heading === null ? markdown : markdown.replace(/^\s*#[^\n]*\n?/, '');
  if (body.trim() === '') return createEmpty(title);

  const imported = await write(() =>
    api.request({
      method: 'POST',
      path: `/api/workspaces/${input.workspaceId}/import/markdown`,
      body: { markdown: body, parentId: input.parentId, title },
      responseSchema: markdownImportResponseSchema,
    }),
  );
  return imported.document.id;
}
