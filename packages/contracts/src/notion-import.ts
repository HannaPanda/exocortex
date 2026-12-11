import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Importing a Notion export (issue #390, ADR-115).
 *
 * The export is Notion's "Markdown & CSV" ZIP, uploaded as an ordinary
 * attachment (a large one goes in parts, ADR-113). An import reads it in two
 * passes, both in the worker and both straight from the storage by ranges:
 *
 *   1. `ANALYZING`: the archive's directory becomes one entry per page,
 *      database, folder, file and inner archive, with sizes and counts per
 *      subtree. That is the preview (`READY`).
 *   2. `QUEUED`/`RUNNING`: the entries somebody chose become pages under a
 *      new page ("Notion-Import <date>") below the target, through the same
 *      Markdown import a single file takes, so the Yjs state stays canonical.
 *      Files become attachments of their page. A second step then points
 *      the links, pictures and relations at what they became.
 *
 * An entry records how far it got, so a retry goes on where the last run
 * stopped and never creates a page twice for an entry it finished.
 */

export const notionImportStatusSchema = z.enum([
  'ANALYZING',
  'READY',
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type NotionImportStatus = z.infer<typeof notionImportStatusSchema>;

/** The statuses a worker is still busy with; cancelling one waits for the worker. */
export const NOTION_IMPORT_ACTIVE_STATUSES = [
  'ANALYZING',
  'QUEUED',
  'RUNNING',
] as const satisfies readonly NotionImportStatus[];

export const notionImportEntryKindSchema = z.enum([
  'PAGE',
  'DATABASE',
  'FOLDER',
  'FILE',
  'ARCHIVE',
]);
export type NotionImportEntryKind = z.infer<typeof notionImportEntryKindSchema>;

/**
 * The kinds this version brings across: pages, folders, since stage 2
 * databases with their rows, and since stage 3 files, which become
 * attachments of the page they belong to. Since stage 4 an inner archive
 * (a ZIP at the top of the export, as Notion writes the parts of a large
 * one) is opened while the export is read and its contents join the tree;
 * an `ARCHIVE` entry is only one that could not be opened, and it says why
 * in `errorCode` (`archive_compressed`, `archive_unreadable`). It is shown
 * and skipped, never imported.
 */
export const NOTION_IMPORTABLE_KINDS = [
  'PAGE',
  'FOLDER',
  'DATABASE',
  'FILE',
] as const satisfies readonly NotionImportEntryKind[];

export const notionImportEntryStatusSchema = z.enum([
  'PENDING',
  'IMPORTED',
  'FAILED',
  'SKIPPED',
  'EXCLUDED',
]);
export type NotionImportEntryStatus = z.infer<typeof notionImportEntryStatusSchema>;

/**
 * Why the whole import stopped, or why one entry did. English codes; every
 * reader renders its own sentence.
 */
export const notionImportErrorCodeSchema = z.enum([
  /** The file is not a ZIP, or its directory cannot be read (an inner archive: the same). */
  'archive_unreadable',
  /**
   * An inner archive that is compressed and too large to open without
   * unpacking it (stage 4). Unpack it on your computer and upload it as a
   * further part of the import.
   */
  'archive_compressed',
  /** The ZIP holds no Markdown or CSV file Notion would write. */
  'archive_empty',
  /** The archive's directory is larger than the worker will hold in memory. */
  'archive_directory_too_large',
  /** The export file was deleted before the import was done with it. */
  'source_missing',
  /** The target page is gone, archived, or no longer writable by the importer. */
  'target_unavailable',
  /** One entry: compressed with a method other than stored or deflate, or encrypted. */
  'entry_unsupported_compression',
  /** One entry: its bytes do not inflate, or the storage refused the range. */
  'entry_unreadable',
  /** One entry: a page larger than the Markdown import takes. */
  'entry_too_large',
  /** One entry: the API refused the page; `errorDetail` says how. */
  'entry_rejected',
  /** One entry: a database row whose database could not be created. */
  'database_failed',
  /**
   * One entry: its links, files or relations could not be pointed at what
   * they became; the page itself is there. `errorDetail` says why.
   */
  'links_failed',
  /**
   * One entry: somebody changed the page after it was imported, so its links
   * and files were left as text rather than overwrite that change.
   */
  'page_changed',
  /** One entry: a kind an older version did not bring across (an inner archive before stage 4). */
  'not_supported_yet',
  /** One entry: something unexpected; `errorDetail` holds the message. */
  'internal',
]);
export type NotionImportErrorCode = z.infer<typeof notionImportErrorCodeSchema>;

export const notionImportCountsSchema = z.object({
  pages: z.number().int().nonnegative(),
  databases: z.number().int().nonnegative(),
  folders: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
  archives: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
});
export type NotionImportCounts = z.infer<typeof notionImportCountsSchema>;

export const notionImportProgressSchema = z.object({
  /** Entries this run is to bring across (after the selection). */
  planned: z.number().int().nonnegative(),
  imported: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type NotionImportProgress = z.infer<typeof notionImportProgressSchema>;

/** The files of one extension in an export; `''` is a file without one. */
export const notionImportFileTypeSchema = z.object({
  extension: z.string(),
  count: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
});
export type NotionImportFileType = z.infer<typeof notionImportFileTypeSchema>;

export const notionImportPartSchema = z.object({
  /** The first part's is null once its file is deleted. */
  attachmentId: idSchema.nullable(),
  filename: z.string(),
  byteSize: z.number().nonnegative(),
});
export type NotionImportPart = z.infer<typeof notionImportPartSchema>;

/**
 * The further parts as stored beside an import (a JSON column the API writes
 * and the worker reads); a value neither can read is no part at all.
 */
export function parseNotionImportParts(value: unknown): NotionImportPart[] {
  const parsed = z.array(notionImportPartSchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** How many ZIP files one import may read as one export (Notion's `…-Part-N.zip`). */
export const NOTION_IMPORT_MAX_PARTS = 50;

export const notionImportSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  status: notionImportStatusSchema,
  errorCode: notionImportErrorCodeSchema.nullable(),
  /** The export, or its first part when Notion split it. */
  source: notionImportPartSchema,
  /**
   * Every ZIP file of the export in the order they were given, the first
   * one (`source`) included. Notion splits a large export into several;
   * they are read as one tree (stage 4).
   */
  parts: z.array(notionImportPartSchema).min(1),
  targetDocumentId: idSchema.nullable(),
  rootDocumentId: idSchema.nullable(),
  rootTitle: z.string().nullable(),
  counts: notionImportCountsSchema,
  /**
   * The files by extension, most bytes first: what a file filter at the
   * start can leave out. Empty before the preview is ready.
   */
  fileTypes: z.array(notionImportFileTypeSchema),
  progress: notionImportProgressSchema,
  cancelRequested: z.boolean(),
  createdAt: isoDateTimeSchema,
  analyzedAt: isoDateTimeSchema.nullable(),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
});
export type NotionImport = z.infer<typeof notionImportSchema>;

export const notionImportListResponseSchema = z.object({
  imports: z.array(notionImportSchema),
});
export type NotionImportListResponse = z.infer<typeof notionImportListResponseSchema>;

export const notionImportResponseSchema = z.object({ import: notionImportSchema });
export type NotionImportResponse = z.infer<typeof notionImportResponseSchema>;

export const createNotionImportRequestSchema = z.object({
  /** The uploaded export, a ZIP attachment of this workspace (its first part). */
  attachmentId: idSchema,
  /**
   * The further parts of the same export, when Notion split it into several
   * ZIP files (`…-Part-2.zip` and on). All parts are read as one export.
   */
  additionalAttachmentIds: z
    .array(idSchema)
    .max(NOTION_IMPORT_MAX_PARTS - 1)
    .optional(),
  /**
   * The page the import lands under. Absent: the page the export was
   * uploaded onto. `null`: the top of the workspace.
   */
  targetDocumentId: idSchema.nullable().optional(),
});
export type CreateNotionImportRequest = z.infer<typeof createNotionImportRequestSchema>;

export const NOTION_IMPORT_MAX_EXCLUDED = 5_000;

/** A file extension as the filter takes it: lower case, no dot; `''` for none. */
export const notionImportFileExtensionSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_+-]{0,16}$/);

export const startNotionImportRequestSchema = z.object({
  /**
   * Entries to leave out, each with everything under it. Absent or empty:
   * everything the export holds.
   */
  excludeEntryIds: z.array(idSchema).max(NOTION_IMPORT_MAX_EXCLUDED).optional(),
  /**
   * The title of the page the import creates under the target. Absent:
   * "Notion-Import <YYYY-MM-DD>".
   */
  rootTitle: z.string().trim().min(1).max(200).optional(),
  /**
   * Files with these extensions stay out (`pdf`, `png`; `''` for a file
   * without one), wherever they are in the export. The pages that show them
   * keep the file's name as text.
   */
  excludeFileExtensions: z.array(notionImportFileExtensionSchema).max(200).optional(),
  /** Files larger than this many bytes stay out. Absent: any size. */
  maxFileBytes: z.number().int().positive().optional(),
});
export type StartNotionImportRequest = z.infer<typeof startNotionImportRequestSchema>;

export const notionImportEntrySchema = z.object({
  id: idSchema,
  parentId: idSchema.nullable(),
  kind: notionImportEntryKindSchema,
  title: z.string(),
  path: z.string(),
  notionId: z.string().nullable(),
  byteSize: z.number().nonnegative(),
  subtree: z.object({
    bytes: z.number().nonnegative(),
    pages: z.number().int().nonnegative(),
    databases: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
  }),
  childCount: z.number().int().nonnegative(),
  /** Whether this version brings the entry across at all (`NOTION_IMPORTABLE_KINDS`). */
  importable: z.boolean(),
  status: notionImportEntryStatusSchema,
  steps: z.array(z.string()),
  documentId: idSchema.nullable(),
  /** A file: the attachment it became, on the page `documentId`. */
  attachmentId: idSchema.nullable(),
  errorCode: notionImportErrorCodeSchema.nullable(),
  errorDetail: z.string().nullable(),
});
export type NotionImportEntry = z.infer<typeof notionImportEntrySchema>;

export const notionImportEntriesQuerySchema = z.object({
  /** Children of this entry; absent for the top level. */
  parentId: idSchema.optional(),
  /** Only entries in this status, across the whole tree (the error list). */
  status: notionImportEntryStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
export type NotionImportEntriesQuery = z.infer<typeof notionImportEntriesQuerySchema>;

export const notionImportEntriesResponseSchema = z.object({
  entries: z.array(notionImportEntrySchema),
  /** How many entries match, beyond this page of them. */
  total: z.number().int().nonnegative(),
});
export type NotionImportEntriesResponse = z.infer<typeof notionImportEntriesResponseSchema>;

/** The default title of the page an import creates, language-neutral for agents. */
export function defaultNotionImportRootTitle(now: Date): string {
  return `Notion-Import ${now.toISOString().slice(0, 10)}`;
}
