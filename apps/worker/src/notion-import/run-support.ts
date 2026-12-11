import { type NotionImportErrorCode } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { ExocortexApiError } from '@exocortex/mcp-tools';

import { type LocatedEntry } from './export-parts';
import { FileUploadFailed } from './file-import';
import { type ExportNode, normalizeNotionMarkdown } from './notion-export';
import { readZipEntry, ZipError } from './zip-reader';

/**
 * What the steps of a Notion import run share (issue #390, ADR-115): the
 * entry as a run reads it, its order, the bounds, the failures an entry can
 * end in, and the cancel check.
 */

/** What one page may inflate to; the Markdown import takes two million characters. */
export const MAX_PAGE_BYTES = 6 * 1024 * 1024;
/** What a database's CSV may inflate to; it is parsed in memory as a whole. */
export const MAX_TABLE_BYTES = 32 * 1024 * 1024;
export const MAX_MARKDOWN_CHARS = 2_000_000;
export const INSERT_BATCH = 1_000;
/** How often a run re-reads whether somebody asked it to stop. */
export const CANCEL_CHECK_MS = 2_000;
export const MAX_TITLE = 300;
export const MAX_ERROR_DETAIL = 500;

export interface RunEntry {
  id: string;
  parentId: string | null;
  position: number;
  kind: ExportNode['kind'];
  path: string;
  title: string;
  notionId: string | null;
  status: string;
  steps: string[];
  documentId: string | null;
  attachmentId: string | null;
  contentStamp: Date | null;
  /** When an earlier run set out to create this entry (stage 4); see `claims.ts`. */
  claimedAt: Date | null;
}

export const RUN_ENTRY_SELECT = {
  id: true,
  parentId: true,
  position: true,
  kind: true,
  path: true,
  title: true,
  notionId: true,
  status: true,
  steps: true,
  documentId: true,
  attachmentId: true,
  contentStamp: true,
  claimedAt: true,
} as const;

/** The entries in the order a reader meets them: each parent before its children. */
export function treeOrder(entries: readonly RunEntry[]): RunEntry[] {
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

/** A file of the archive as text: a CSV as it is, a page made fit for the Markdown import. */
export async function readArchiveText(
  located: LocatedEntry | undefined,
  options: { raw?: boolean } = {},
): Promise<string | null> {
  if (located === undefined) return null;
  const csv = located.entry.name.toLowerCase().endsWith('.csv');
  const bytes = await readZipEntry(located.source, located.entry, {
    maxBytes: csv ? MAX_TABLE_BYTES : MAX_PAGE_BYTES,
  });
  const text = bytes.toString('utf8');
  return csv || options.raw === true ? text : normalizeNotionMarkdown(text);
}

export function describeFailure(error: unknown): {
  code: NotionImportErrorCode;
  detail: string | null;
} {
  if (error instanceof ZipError) {
    if (error.code === 'unsupported_compression') {
      return { code: 'entry_unsupported_compression', detail: null };
    }
    if (error.code === 'too_large') return { code: 'entry_too_large', detail: null };
    return { code: 'entry_unreadable', detail: error.message };
  }
  if (error instanceof EntryTooLarge) return { code: 'entry_too_large', detail: null };
  if (error instanceof FileUploadFailed) return { code: 'entry_rejected', detail: error.message };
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

export class EntryTooLarge extends Error {}
export class EntryMissing extends Error {}
export class DatabaseMissing extends Error {}

/** Reads, at most every two seconds, whether somebody asked the run to stop; ends it if so. */
export function cancelGuard(
  prisma: PrismaClient,
  importId: string,
  logger: Logger,
): () => Promise<boolean> {
  let lastCheck = Date.now();
  return async () => {
    if (Date.now() - lastCheck <= CANCEL_CHECK_MS) return false;
    lastCheck = Date.now();
    const state = await prisma.notionImport.findUnique({
      where: { id: importId },
      select: { cancelRequestedAt: true },
    });
    if (state === null) return true;
    if (state.cancelRequestedAt === null) return false;
    await prisma.notionImport.update({
      where: { id: importId },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    logger.info('Notion import cancelled');
    return true;
  };
}
