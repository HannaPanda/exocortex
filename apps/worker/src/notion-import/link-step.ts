import { attachmentDownloadPath, documentContentWriteResponseSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';

import {
  type DatabaseImportIo,
  fullTablePath,
  linkRelations,
  loadDatabase,
} from './database-import';
import { type LocatedEntry } from './export-parts';
import { readNotionTable, splitRowPage } from './notion-database';
import { leadingHeading } from './notion-export';
import {
  fileBlock,
  fileKindOf,
  type LinkedFile,
  type LinkedPage,
  type LinkTargets,
  resolveNotionMarkdown,
} from './notion-links';
import {
  cancelGuard,
  describeFailure,
  EntryMissing,
  EntryTooLarge,
  INSERT_BATCH,
  MAX_MARKDOWN_CHARS,
  readArchiveText,
  RUN_ENTRY_SELECT,
  type RunEntry,
  treeOrder,
} from './run-support';

class PageChanged extends Error {}

/**
 * The second step (issue #390, stage 3), once every page and file of the run
 * exists: links between imported pages are pointed at the new pages, pictures
 * and files at their attachments, files a page never mentions are shown at
 * its end, and relation columns are created and filled.
 *
 * A page is rewritten whole through the ordinary content route, so an open
 * editor receives the change through the collaboration server (ADR-016), and
 * only while it still carries the revision it had when it was imported: a
 * page somebody changed since keeps its text (`page_changed`). A database's
 * second step writes only columns and values.
 *
 * Returns true when the import was cancelled on the way.
 */
export async function linkStep(input: {
  prisma: PrismaClient;
  importId: string;
  workspaceId: string;
  userId: string;
  api: ExocortexApiClient;
  write: <T>(call: () => Promise<T>) => Promise<T>;
  /** Every file of the export and the archive it lies in (stage 4). */
  byPath: ReadonlyMap<string, LocatedEntry>;
  databaseIo: DatabaseImportIo;
  relationTarget: (notionIds: readonly string[]) => string | null;
  logger: Logger;
}): Promise<boolean> {
  const { prisma } = input;
  const { importId, byPath } = input;
  const entries = treeOrder(
    await prisma.notionImportEntry.findMany({ where: { importId }, select: RUN_ENTRY_SELECT }),
  );
  const owed = entries.filter(
    (entry) =>
      entry.status === 'IMPORTED' &&
      entry.contentStamp !== null &&
      entry.documentId !== null &&
      !entry.steps.includes('links'),
  );
  if (owed.length === 0) return false;

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const imported = entries.filter(
    (entry) => entry.status === 'IMPORTED' && entry.documentId !== null,
  );
  const targets = await linkTargetsOf(prisma, imported);
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { locale: true },
  });
  const t = serverTranslator(resolveLocale({ preference: user?.locale ?? null }), 'dialogs');
  const words = { notImported: t('notionImport.notImported') };

  const columnNames = new Map<string, Set<string>>();
  const columnNamesOf = async (database: RunEntry): Promise<Set<string>> => {
    const known = columnNames.get(database.id);
    if (known !== undefined) return known;
    const text = await readArchiveText(
      byPath.get(fullTablePath(database.path, (path) => byPath.has(path))),
    );
    const table = readNotionTable(text ?? '');
    const names = new Set([table.titleName, ...table.columns.map((column) => column.name)]);
    columnNames.set(database.id, names);
    return names;
  };
  const documentOfEntry = (entryId: string): string | null => {
    const entry = byId.get(entryId);
    return entry?.status === 'IMPORTED' ? entry.documentId : null;
  };
  const rowByNotionId = new Map<string, string>();
  for (const entry of imported) {
    const parent = entry.parentId === null ? undefined : byId.get(entry.parentId);
    if (entry.kind === 'PAGE' && parent?.kind === 'DATABASE' && entry.notionId !== null) {
      rowByNotionId.set(entry.notionId, entry.documentId ?? '');
    }
  }

  const linkPage = async (entry: RunEntry, documentId: string, stamp: Date): Promise<void> => {
    const content = await prisma.documentContent.findUnique({
      where: { documentId },
      select: { yjsUpdatedAt: true },
    });
    if (content === null || content.yjsUpdatedAt.getTime() !== stamp.getTime()) {
      throw new PageChanged();
    }
    let base = '';
    if (entry.kind === 'PAGE') {
      const raw = await readArchiveText(byPath.get(entry.path), { raw: true });
      if (raw === null) throw new EntryMissing();
      const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
      const parent = entry.parentId === null ? undefined : byId.get(entry.parentId);
      if (parent?.kind === 'DATABASE') {
        base = splitRowPage(text, entry.title, await columnNamesOf(parent)).body;
      } else {
        base = leadingHeading(text) === null ? text : text.replace(/^\s*#[^\n]*\n?/, '');
      }
    }
    const resolved = resolveNotionMarkdown(base, entry.path, targets, words);
    const unshown = imported.flatMap((child) => {
      if (child.parentId !== entry.id || child.kind !== 'FILE') return [];
      if (resolved.shownFiles.has(child.path)) return [];
      const file = targets.fileAt(child.path);
      return file === null ? [] : [fileBlock(file)];
    });
    const markdown = [resolved.markdown.trim(), ...unshown]
      .filter((part) => part !== '')
      .join('\n\n');
    if (markdown === '') return;
    if (markdown.length > MAX_MARKDOWN_CHARS) throw new EntryTooLarge();
    await input.write(() =>
      input.api.request({
        method: 'POST',
        path: `/api/documents/${documentId}/content`,
        body: {
          markdown,
          mode: 'replace',
          expectedYjsUpdatedAt: stamp.toISOString(),
          pageLinkTargets: resolved.pageLinkTargets.slice(0, 2_000),
        },
        responseSchema: documentContentWriteResponseSchema,
      }),
    );
  };

  const stop = cancelGuard(prisma, importId, input.logger);
  for (const entry of owed) {
    if (await stop()) return true;
    const documentId = entry.documentId;
    const stamp = entry.contentStamp;
    if (documentId === null || stamp === null) continue;
    try {
      if (entry.kind === 'DATABASE') {
        const context = await loadDatabase(input.databaseIo, {
          tablePath: fullTablePath(entry.path, (path) => byPath.has(path)),
          collectionId: documentId,
          rowPages: entries.filter((row) => row.parentId === entry.id && row.kind === 'PAGE'),
          relationTarget: input.relationTarget,
        });
        await linkRelations(input.databaseIo, context, {
          collectionOf: documentOfEntry,
          rowByNotionId: (notionId) => rowByNotionId.get(notionId) ?? null,
          documentOf: documentOfEntry,
        });
      } else {
        await linkPage(entry, documentId, stamp);
      }
      await prisma.notionImportEntry.update({
        where: { id: entry.id },
        data: { steps: { push: 'links' } },
      });
    } catch (error) {
      await recordLinkFailure(prisma, input.logger, importId, entry.id, error);
    }
  }
  return false;
}

/** A second step that failed: the page stays, its entry says why. */
async function recordLinkFailure(
  prisma: PrismaClient,
  logger: Logger,
  importId: string,
  entryId: string,
  error: unknown,
): Promise<void> {
  const changed =
    error instanceof PageChanged ||
    (error instanceof ExocortexApiError && error.code === 'document_content_conflict');
  const { detail } = describeFailure(error);
  if (!changed) logger.warn('Notion links failed', { entryId, detail });
  await prisma.$transaction([
    prisma.notionImportEntry.update({
      where: { id: entryId },
      data: {
        status: 'FAILED',
        errorCode: changed ? 'page_changed' : 'links_failed',
        errorDetail: changed ? null : detail,
      },
    }),
    prisma.notionImport.update({
      where: { id: importId },
      data: { importedEntries: { decrement: 1 }, failedEntries: { increment: 1 } },
    }),
  ]);
}

/** What the pages and files of this import became, for `resolveNotionMarkdown`. */
async function linkTargetsOf(
  prisma: PrismaClient,
  imported: readonly RunEntry[],
): Promise<LinkTargets> {
  const titles = new Map<string, string>();
  const documentIds = [
    ...new Set(
      imported.flatMap((entry) =>
        entry.kind === 'FILE' || entry.documentId === null ? [] : [entry.documentId],
      ),
    ),
  ];
  for (let start = 0; start < documentIds.length; start += INSERT_BATCH) {
    const rows = await prisma.document.findMany({
      where: { id: { in: documentIds.slice(start, start + INSERT_BATCH) } },
      select: { id: true, title: true },
    });
    for (const row of rows) titles.set(row.id, row.title);
  }
  const attachmentIds = imported.flatMap((entry) =>
    entry.kind === 'FILE' && entry.attachmentId !== null ? [entry.attachmentId] : [],
  );
  const mimeTypes = new Map<string, string>();
  for (let start = 0; start < attachmentIds.length; start += INSERT_BATCH) {
    const rows = await prisma.attachment.findMany({
      where: { id: { in: attachmentIds.slice(start, start + INSERT_BATCH) }, deletedAt: null },
      select: { id: true, mimeType: true },
    });
    for (const row of rows) mimeTypes.set(row.id, row.mimeType);
  }

  const pages = new Map<string, LinkedPage>();
  const byNotionId = new Map<string, LinkedPage>();
  const files = new Map<string, LinkedFile>();
  for (const entry of imported) {
    if (entry.kind === 'FILE') {
      const mimeType = entry.attachmentId === null ? undefined : mimeTypes.get(entry.attachmentId);
      if (entry.attachmentId === null || mimeType === undefined) continue;
      files.set(entry.path, {
        embedUrl: attachmentDownloadPath(entry.attachmentId),
        kind: fileKindOf(mimeType),
        name: entry.title,
      });
      continue;
    }
    const title = entry.documentId === null ? undefined : titles.get(entry.documentId);
    if (entry.documentId === null || title === undefined) continue;
    const page = { documentId: entry.documentId, title };
    pages.set(entry.path, page);
    if (entry.notionId !== null) byNotionId.set(entry.notionId, page);
  }
  return {
    pageAt: (path) => pages.get(path) ?? null,
    pageByNotionId: (notionId) => byNotionId.get(notionId) ?? null,
    fileAt: (path) => files.get(path) ?? null,
  };
}
