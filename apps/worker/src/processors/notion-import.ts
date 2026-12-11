import { randomUUID } from 'node:crypto';

import {
  documentSummarySchema,
  type NotionImportErrorCode,
  parseNotionImportParts,
  type QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { type Adopter, createAdopter } from '../notion-import/claims';
import { type DatabaseImportIo } from '../notion-import/database-import';
import {
  databaseSteps,
  FIRST_STEPS,
  type FirstStep,
  importEntry,
  relationTargetFinder,
} from '../notion-import/entry-steps';
import { type LocatedEntry, type OpenedExport, openExport } from '../notion-import/export-parts';
import { type FileImportIo, importFile } from '../notion-import/file-import';
import { linkStep } from '../notion-import/link-step';
import { buildExportTree, type ExportNode, subtreeTotals } from '../notion-import/notion-export';
import {
  cancelGuard,
  describeFailure,
  EntryMissing,
  INSERT_BATCH,
  MAX_TITLE,
  readArchiveText,
  RUN_ENTRY_SELECT,
  type RunEntry,
  treeOrder,
} from '../notion-import/run-support';
import { ZipError, type ZipSource } from '../notion-import/zip-reader';

export interface NotionImportDependencies {
  prisma: PrismaClient;
  storage: ObjectStorage;
  /** The API as the person who started the import; null without a service-token secret. */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  /** The API on loopback, for the part addresses of a large file (stage 3). */
  apiBaseUrl: string;
  /** Waits between two API writes; a test passes a no-op. */
  sleep?: (milliseconds: number) => Promise<void>;
  fetch?: typeof fetch;
}

/**
 * A service token lives five minutes (`SERVICE_TOKEN_TTL_SECONDS`) and an
 * import runs for hours, so the client is minted again well before the
 * token it carries expires.
 */
const CLIENT_MAX_AGE_MS = 60_000;

function refreshingClient(make: () => ExocortexApiClient): ExocortexApiClient {
  let client = make();
  let madeAt = Date.now();
  const current = (): ExocortexApiClient => {
    if (Date.now() - madeAt > CLIENT_MAX_AGE_MS) {
      client = make();
      madeAt = Date.now();
    }
    return client;
  };
  return {
    request: (input) => current().request(input),
    upload: (input) => current().upload(input),
  };
}

/** The archive's directory is held in memory; 64 MiB is about 400 000 files. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
/**
 * The API allows 300 requests a minute from one address, and the worker
 * shares loopback with every AI run's tool calls. 400 ms between two writes
 * keeps an import at 150 a minute, half the budget.
 */
const WRITE_SPACING_MS = 400;
const RATE_LIMIT_PAUSE_MS = 20_000;
const RATE_LIMIT_ATTEMPTS = 5;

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

/** One ZIP file of the export as the worker reads it, from the storage by ranges. */
async function openPart(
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

/**
 * Every part of the export, read as one (stage 4): the first one on the row
 * and the further ones Notion split it into, each with the archives inside
 * it. Any part gone or unreadable stops the import.
 */
async function openExportOf(
  dependencies: NotionImportDependencies,
  current: { sourceAttachmentId: string | null; additionalParts: unknown },
): Promise<OpenedExport> {
  const ids = [
    current.sourceAttachmentId,
    ...parseNotionImportParts(current.additionalParts).map((part) => part.attachmentId),
  ];
  const parts: ZipSource[] = [];
  for (const id of ids) parts.push(await openPart(dependencies, id));
  try {
    return await openExport(parts, { maxDirectoryBytes: MAX_DIRECTORY_BYTES });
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
  /** An inner archive that stayed closed: why (stage 4). */
  errorCode: NotionImportErrorCode | null;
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
      errorCode: item.node.note ?? null,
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
    select: { status: true, sourceAttachmentId: true, additionalParts: true },
  });
  if (current?.status !== 'ANALYZING') return;

  const opened = await openExportOf(dependencies, current);
  const tree = buildExportTree(opened.files);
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
      fileTypes: fileTypesOf(rows),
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
  logger.info('Notion export analysed', {
    entries: rows.length,
    totalBytes,
    unopenedArchives: count('ARCHIVE'),
  });
}

/** The files by extension, most bytes first, for the filter at the start (stage 3). */
export function fileTypesOf(
  rows: readonly Pick<EntryRow, 'kind' | 'path' | 'byteSize'>[],
): { extension: string; count: number; bytes: number }[] {
  const types = new Map<string, { extension: string; count: number; bytes: number }>();
  for (const row of rows) {
    if (row.kind !== 'FILE') continue;
    const extension = (/\.([^./]+)$/.exec(row.path)?.[1] ?? '').toLowerCase().slice(0, 16);
    const type = types.get(extension) ?? { extension, count: 0, bytes: 0 };
    type.count += 1;
    type.bytes += row.byteSize;
    types.set(extension, type);
  }
  return [...types.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count);
}

/** One write through the API, paced, and patient with the rate limit. */
function pacedWriter(
  sleep: (milliseconds: number) => Promise<void>,
): <T>(call: () => Promise<T>) => Promise<T> {
  return async <T>(call: () => Promise<T>): Promise<T> => {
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
}

/** The import's own page under the target, created once and remembered. */
async function ensureRoot(
  prisma: PrismaClient,
  current: {
    id: string;
    workspaceId: string;
    rootDocumentId: string | null;
    rootTitle: string | null;
    targetDocumentId: string | null;
    /** When the import first started; the root is looked for from then on. */
    startedAt: Date | null;
  },
  api: ExocortexApiClient,
  write: <T>(call: () => Promise<T>) => Promise<T>,
  adopter: Adopter,
): Promise<string> {
  if (current.rootDocumentId !== null) return current.rootDocumentId;
  const title = (current.rootTitle ?? 'Notion-Import').slice(0, MAX_TITLE);
  try {
    // A run that died after creating the root and before recording it
    // (stage 4): the root is the one page of that title the importer made
    // under the target since the import first started.
    const adopted = await adopter.page(current.startedAt, current.targetDocumentId, title);
    const root =
      adopted ??
      (
        await write(() =>
          api.request({
            method: 'POST',
            path: `/api/workspaces/${current.workspaceId}/documents`,
            body: { title, parentId: current.targetDocumentId },
            responseSchema: documentSummarySchema,
          }),
        )
      ).id;
    await prisma.notionImport.update({
      where: { id: current.id },
      data: { rootDocumentId: root },
    });
    return root;
  } catch (error) {
    if (error instanceof ExocortexApiError) throw new ImportStop('target_unavailable');
    throw error;
  }
}

/**
 * The page's revision once imported, which its second step must still find
 * (stage 3). A database's second step writes no page text: any stamp says
 * that it is owed.
 */
async function stampOf(prisma: PrismaClient, entry: RunEntry, documentId: string): Promise<Date> {
  if (entry.kind === 'DATABASE') return new Date();
  const content = await prisma.documentContent.findUnique({
    where: { documentId },
    select: { yjsUpdatedAt: true },
  });
  return content?.yjsUpdatedAt ?? new Date(0);
}

/**
 * Claims an entry before anything is created for it, so a run after a crash
 * can find what this one made (stage 4, `claims.ts`). An earlier claim is
 * kept: it is the moment from which to look.
 */
async function claim(prisma: PrismaClient, entry: RunEntry): Promise<void> {
  if (entry.claimedAt !== null || entry.steps.some((step) => FIRST_STEPS.has(step))) return;
  await prisma.notionImportEntry.update({
    where: { id: entry.id },
    data: { claimedAt: new Date() },
  });
}

/** A file entry: the attachment an earlier run made before it died, or a new upload. */
async function importFileEntry(
  io: FileImportIo,
  adopter: Adopter,
  entry: RunEntry,
  input: { located: LocatedEntry | undefined; documentId: string },
): Promise<string> {
  const { located, documentId } = input;
  if (located === undefined) throw new EntryMissing();
  const adopted = await adopter.file(entry.claimedAt, documentId, entry.title);
  if (adopted !== null) return adopted;
  const file = await importFile(io, {
    source: located.source,
    zipEntry: located.entry,
    filename: entry.title,
    documentId,
  });
  return file.attachmentId;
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
  const { apiClientFor } = dependencies;
  if (apiClientFor === null) throw new ImportStop('internal');
  const api = refreshingClient(() => apiClientFor(current.createdById));

  await prisma.notionImport.update({
    where: { id: importId },
    data: { status: 'RUNNING', startedAt: current.startedAt ?? new Date(), errorCode: null },
  });

  const { byPath } = await openExportOf(dependencies, current);

  const write = pacedWriter(sleep);
  const adopter = createAdopter(prisma, {
    importId,
    workspaceId: current.workspaceId,
    userId: current.createdById,
  });

  const rootId = await ensureRoot(prisma, current, api, write, adopter);

  const entries = treeOrder(
    await prisma.notionImportEntry.findMany({ where: { importId }, select: RUN_ENTRY_SELECT }),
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
  const relationTarget = relationTargetFinder(entries);
  const databaseIo: DatabaseImportIo = {
    api,
    write,
    workspaceId: current.workspaceId,
    readText: (path, options) => readArchiveText(byPath.get(path), options),
  };
  const { importDatabase, importDatabaseRow, relationsOwed } = databaseSteps({
    io: databaseIo,
    entries,
    hasPath: (path) => byPath.has(path),
    documentOf,
    placeUnder,
    recordPage,
    relationTarget,
    adopter,
  });
  const fileIo: FileImportIo = {
    api,
    write,
    workspaceId: current.workspaceId,
    apiBaseUrl: dependencies.apiBaseUrl,
    fetch: dependencies.fetch,
  };
  /** Whether a page has files under it, which its second step shows. */
  const hasFiles = (entry: RunEntry): boolean =>
    entries.some(
      (child) =>
        child.parentId === entry.id && child.kind === 'FILE' && child.status !== 'EXCLUDED',
    );

  /** Which step an entry takes: a database, one of its rows, a file, or a page or folder. */
  const importAny = async (entry: RunEntry): Promise<FirstStep> => {
    const done = entry.steps.find((step) => FIRST_STEPS.has(step));
    // A retry of an entry whose second step failed: what it became is there.
    if (done !== undefined && entry.documentId !== null) {
      return {
        documentId: entry.documentId,
        attachmentId: entry.attachmentId,
        step: null,
        owesLinks: entry.contentStamp !== null,
      };
    }
    const parent = entry.parentId === null ? undefined : entryById.get(entry.parentId);
    if (entry.kind === 'DATABASE') {
      const documentId = await importDatabase(entry);
      return { documentId, attachmentId: null, step: 'database', owesLinks: relationsOwed(entry) };
    }
    if (entry.kind === 'FILE') {
      const documentId = placeUnder(entry);
      const attachmentId = await importFileEntry(fileIo, adopter, entry, {
        located: byPath.get(entry.path),
        documentId,
      });
      return { documentId, attachmentId, step: 'file', owesLinks: false };
    }
    if (entry.kind === 'PAGE' && parent?.kind === 'DATABASE') {
      const row = await importDatabaseRow(entry, parent);
      return {
        documentId: row.documentId,
        attachmentId: null,
        step: 'row',
        owesLinks: row.references || hasFiles(entry),
      };
    }
    const parentId = placeUnder(entry);
    const page = await importEntry({
      entry,
      parentId,
      workspaceId: current.workspaceId,
      api,
      write,
      located: byPath.get(entry.path),
      adopt: (title) => adopter.page(entry.claimedAt, parentId, title),
    });
    return {
      documentId: page.documentId,
      attachmentId: null,
      step: 'page',
      owesLinks: page.references || hasFiles(entry),
    };
  };

  const stop = cancelGuard(prisma, importId, logger);
  let refusals = 0;
  for (const entry of entries) {
    if (entry.status !== 'PENDING') continue;
    if (await stop()) return;

    try {
      await claim(prisma, entry);
      const { documentId, attachmentId, step, owesLinks } = await importAny(entry);
      documentOf.set(entry.id, documentId);
      refusals = 0;
      const contentStamp =
        step === null
          ? entry.contentStamp
          : owesLinks
            ? await stampOf(prisma, entry, documentId)
            : null;
      await prisma.$transaction([
        prisma.notionImportEntry.update({
          where: { id: entry.id },
          data: {
            status: 'IMPORTED',
            documentId,
            attachmentId,
            contentStamp,
            ...(step === null ? {} : { steps: { push: step } }),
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

  const stopped = await linkStep({
    prisma,
    importId,
    workspaceId: current.workspaceId,
    userId: current.createdById,
    api,
    write,
    byPath,
    databaseIo,
    relationTarget,
    logger,
  });
  if (stopped) return;

  await prisma.notionImport.update({
    where: { id: importId },
    data: { status: 'COMPLETED', finishedAt: new Date() },
  });
  logger.info('Notion import finished');
}
