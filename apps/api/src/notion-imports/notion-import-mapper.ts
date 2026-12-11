import { z } from 'zod';

import {
  NOTION_IMPORTABLE_KINDS,
  type NotionImport,
  type NotionImportEntry,
  type NotionImportEntryKind,
  type NotionImportErrorCode,
  notionImportErrorCodeSchema,
  type NotionImportFileType,
  notionImportFileTypeSchema,
  type NotionImportPart,
  parseNotionImportParts,
} from '@exocortex/contracts';
import { type NotionImport as NotionImportRow, type Prisma } from '@exocortex/database';

export const NOTION_IMPORT_ENTRY_SELECT = {
  id: true,
  parentId: true,
  kind: true,
  title: true,
  path: true,
  notionId: true,
  byteSize: true,
  subtreeBytes: true,
  subtreePages: true,
  subtreeDatabases: true,
  subtreeFiles: true,
  childCount: true,
  status: true,
  steps: true,
  documentId: true,
  attachmentId: true,
  errorCode: true,
  errorDetail: true,
} satisfies Prisma.NotionImportEntrySelect;

type EntryRow = Prisma.NotionImportEntryGetPayload<{ select: typeof NOTION_IMPORT_ENTRY_SELECT }>;

/** A code written by an older or newer worker is read as `internal`, never as a crash. */
function errorCode(value: string | null): NotionImportErrorCode | null {
  if (value === null) return null;
  const parsed = notionImportErrorCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'internal';
}

/** The column is written by the worker; anything it does not recognise is left out. */
function fileTypes(value: Prisma.JsonValue): NotionImportFileType[] {
  const parsed = z.array(notionImportFileTypeSchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}

export function mapNotionImport(row: NotionImportRow): NotionImport {
  const source: NotionImportPart = {
    attachmentId: row.sourceAttachmentId,
    filename: row.sourceFilename,
    byteSize: row.sourceBytes,
  };
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    status: row.status,
    errorCode: errorCode(row.errorCode),
    source,
    parts: [source, ...parseNotionImportParts(row.additionalParts)],
    targetDocumentId: row.targetDocumentId,
    rootDocumentId: row.rootDocumentId,
    rootTitle: row.rootTitle,
    counts: {
      pages: row.totalPages,
      databases: row.totalDatabases,
      folders: row.totalFolders,
      files: row.totalFiles,
      archives: row.totalArchives,
      bytes: row.totalBytes,
    },
    fileTypes: fileTypes(row.fileTypes),
    progress: {
      planned: row.plannedEntries,
      imported: row.importedEntries,
      failed: row.failedEntries,
      skipped: row.skippedEntries,
    },
    cancelRequested: row.cancelRequestedAt !== null,
    createdAt: row.createdAt.toISOString(),
    analyzedAt: row.analyzedAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export function mapNotionImportEntry(row: EntryRow): NotionImportEntry {
  return {
    id: row.id,
    parentId: row.parentId,
    kind: row.kind,
    title: row.title,
    path: row.path,
    notionId: row.notionId,
    byteSize: row.byteSize,
    subtree: {
      bytes: row.subtreeBytes,
      pages: row.subtreePages,
      databases: row.subtreeDatabases,
      files: row.subtreeFiles,
    },
    childCount: row.childCount,
    importable: (NOTION_IMPORTABLE_KINDS as readonly NotionImportEntryKind[]).includes(row.kind),
    status: row.status,
    steps: row.steps,
    documentId: row.documentId,
    attachmentId: row.attachmentId,
    errorCode: errorCode(row.errorCode),
    errorDetail: row.errorDetail,
  };
}
