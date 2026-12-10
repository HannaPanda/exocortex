import { z } from 'zod';

import { documentPathEntrySchema } from './documents';
import {
  DOCUMENT_ICON_COLORS,
  documentTypeSchema,
  idSchema,
  isoDateTimeSchema,
} from './primitives';

/**
 * A page as the overview names it: enough to draw a row, never enough to render
 * the page. The path is what separates this from a bare title — a workspace can
 * hold three pages called "Notizen", and a landing view that shows only titles
 * makes the reader guess which one it means.
 */
export const overviewDocumentSchema = z.object({
  id: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
  iconColor: z.enum(DOCUMENT_ICON_COLORS).nullable(),
  type: documentTypeSchema,
  /** Ancestors, root first, excluding the document itself. Empty at top level. */
  path: z.array(documentPathEntrySchema),
});
export type OverviewDocument = z.infer<typeof overviewDocumentSchema>;

/**
 * A page in the "carry on" list.
 *
 * `editedAt` is the later of the document row's own `updatedAt` and the last
 * binary Yjs write. Neither alone is the answer: the row is only touched by a
 * rename, a move or an icon change, and the Yjs timestamp is missing for a page
 * whose body was never opened. Sorting by the row alone would rank a rename
 * above an hour of writing, which is exactly backwards.
 */
export const recentlyEditedDocumentSchema = overviewDocumentSchema.extend({
  editedAt: isoDateTimeSchema,
  editedByName: z.string().nullable(),
});
export type RecentlyEditedDocument = z.infer<typeof recentlyEditedDocumentSchema>;

/** A database (`type: 'COLLECTION'`) with the size of its table. */
export const overviewDatabaseSchema = overviewDocumentSchema.extend({
  rowCount: z.number().int().nonnegative(),
});
export type OverviewDatabase = z.infer<typeof overviewDatabaseSchema>;

/** A top-level page, with the size of the branch hanging under it. */
export const overviewSectionSchema = overviewDocumentSchema.extend({
  descendantCount: z.number().int().nonnegative(),
});
export type OverviewSection = z.infer<typeof overviewSectionSchema>;

/**
 * One thing that wants a decision, with somewhere to click.
 *
 * A bare count is a nag, not a task: "3 offene Kommentare" without the pages
 * they sit on leaves the reader searching. `documents` carries the first few
 * targets so the item is actionable from the landing view itself.
 */
export const overviewAttentionSchema = z.object({
  count: z.number().int().nonnegative(),
  documents: z.array(overviewDocumentSchema),
});
export type OverviewAttention = z.infer<typeof overviewAttentionSchema>;

export const workspaceAttentionSchema = z.object({
  /** Comment threads nobody has resolved. */
  openComments: overviewAttentionSchema,
  /** Pages carrying a `[[reference]]` that resolves to nothing. */
  brokenLinks: overviewAttentionSchema,
  /**
   * Attachments whose text extraction failed, or is waiting for an engine
   * that cannot be reached (ADR-110). A file that is merely queued is not
   * stalled: it is counted in `textExtraction` instead (issue #272).
   */
  stalledAttachments: overviewAttentionSchema,
  /**
   * Pages that open with a heading resembling their own title.
   *
   * A heading that repeats the title exactly never reaches the page any more --
   * the write endpoint leaves it out. One that only resembles it is left alone
   * there, because deleting content on a resemblance is guessing. It is
   * reported here instead, where a person decides.
   */
  duplicateTitleHeadings: overviewAttentionSchema,
});
export type WorkspaceAttention = z.infer<typeof workspaceAttentionSchema>;

/**
 * How far ahead "Demnächst fällig" looks, in days, and how many rows it draws.
 * Exported so the browser and the tool can name the window in words.
 */
export const OVERVIEW_UPCOMING_DAYS = 7;
export const OVERVIEW_UPCOMING_LIMIT = 8;

/**
 * A dated row of a calendar view that has not ended yet and starts within
 * `OVERVIEW_UPCOMING_DAYS` (issue #353).
 *
 * The row is an ordinary page, so it is an `OverviewDocument` whose path ends
 * at its database. The date is the cell the calendar view plots it on, read
 * from the stored value: an all-day span is a UTC calendar date, a timed one
 * an instant. `endsAt` is the exclusive end and null when the span states none.
 */
export const overviewUpcomingEntrySchema = overviewDocumentSchema.extend({
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema.nullable(),
  allDay: z.boolean(),
  /** The database the row belongs to, which is also the last entry of `path`. */
  databaseId: idSchema,
  /** The DATE column the calendar view plots, by name, for a database with two. */
  propertyName: z.string(),
});
export type OverviewUpcomingEntry = z.infer<typeof overviewUpcomingEntrySchema>;

/**
 * "Demnächst fällig". `enabled` is the reader's own preference
 * (`overviewUpcoming`); when it is off nothing is looked up and `entries` is
 * empty, which is a different answer from an empty calendar.
 */
export const overviewUpcomingSchema = z.object({
  enabled: z.boolean(),
  entries: z.array(overviewUpcomingEntrySchema),
});
export type OverviewUpcoming = z.infer<typeof overviewUpcomingSchema>;

export const workspaceOverviewStatsSchema = z.object({
  pageCount: z.number().int().nonnegative(),
  databaseCount: z.number().int().nonnegative(),
  /** Pages edited within the last seven days. */
  editedThisWeek: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
  attachmentCount: z.number().int().nonnegative(),
  attachmentBytes: z.number().int().nonnegative(),
});
export type WorkspaceOverviewStats = z.infer<typeof workspaceOverviewStatsSchema>;

/**
 * How far the text recognition of this workspace's files has got (issue #272,
 * ADR-114): what a bulk import is waiting for, readable while it runs.
 *
 * `queued` are files still to be read, `waiting` those whose engine is
 * unreachable and that are tried again on their own (ADR-110), `readLastHour`
 * the files finished in the last hour, which is the import's pace. All three
 * are zero when nothing is outstanding.
 */
export const workspaceTextExtractionSchema = z.object({
  queued: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
  readLastHour: z.number().int().nonnegative(),
});
export type WorkspaceTextExtraction = z.infer<typeof workspaceTextExtractionSchema>;

/**
 * Everything the landing view of a workspace draws, in one answer.
 *
 * One endpoint rather than six: the view is worthless until all of it is there,
 * so six requests would only buy six chances to render half a page.
 */
export const workspaceOverviewResponseSchema = z.object({
  workspaceId: idSchema,
  workspaceName: z.string(),
  stats: workspaceOverviewStatsSchema,
  recentlyEdited: z.array(recentlyEditedDocumentSchema),
  databases: z.array(overviewDatabaseSchema),
  sections: z.array(overviewSectionSchema),
  attention: workspaceAttentionSchema,
  upcoming: overviewUpcomingSchema,
  textExtraction: workspaceTextExtractionSchema,
});
export type WorkspaceOverviewResponse = z.infer<typeof workspaceOverviewResponseSchema>;
