import { z } from 'zod';

import { attachmentScreeningSchema, untrustedOriginSchema } from './ai-trust';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Stored foreign text, listed for one person, and their mark that a single
 * piece of it is safe for their own runs (issue #430, ADR-096 addendum).
 *
 * The built-in AI closes writing once a run has read text from outside
 * (ADR-030). Three kinds of such text are stored and can be shown in a list:
 *
 * - `file`: an attachment's text or a picture's description that is not the
 *   reader's own upload screened clean (ADR-096, ADR-102, ADR-107): somebody
 *   else's upload, a file fetched from the web, a screening that found
 *   something, failed or has not run;
 * - `appointment`: one row of a calendar mirror (ADR-109), whose title,
 *   description and place are whatever an organizer wrote;
 * - `ai_cell`: a value an AI fill wrote from foreign material (ADR-099) that
 *   is not the requester's own trusted material.
 *
 * Nothing else is listed and nothing else can be marked: a web page or an
 * external MCP server's answer a run fetched is gone with the run, and a chat
 * message keeps the origin it was stored with.
 *
 * A mark is bound to the content by a fingerprint the server computes; it is
 * the person's, set at the browser only, and stops counting the moment the
 * content changes.
 */

export const FOREIGN_CONTENT_KINDS = ['file', 'appointment', 'ai_cell'] as const;
export const foreignContentKindSchema = z.enum(FOREIGN_CONTENT_KINDS);
export type ForeignContentKind = z.infer<typeof foreignContentKindSchema>;

/**
 * Why an entry is foreign for the reader: a file's reason from
 * `attachmentTrustFor` (never a trusted one), `calendar` for an appointment,
 * `ai_fill` for a value a model wrote from foreign material.
 */
export const FOREIGN_CONTENT_REASONS = [
  'not_own',
  'fetched',
  'unscreened',
  'flagged',
  'screen_failed',
  'calendar',
  'ai_fill',
] as const;
export const foreignContentReasonSchema = z.enum(FOREIGN_CONTENT_REASONS);
export type ForeignContentReason = z.infer<typeof foreignContentReasonSchema>;

/** A fingerprint as the server computes it: SHA-256, lower-case hex. */
export const foreignContentFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Where an entry sits: a file on a page (or a database row) or on a chat
 * message, an appointment or a value in a database.
 */
export const foreignContentPlaceSchema = z.object({
  kind: z.enum(['page', 'conversation', 'database']),
  /** The page a file hangs on, or the row of an appointment or a value. */
  documentId: idSchema.nullable(),
  /** The chat a file was sent in. */
  conversationId: idSchema.nullable(),
  /** The database of an appointment or a value. */
  databaseId: idSchema.nullable(),
  /** The page's, the chat's or the database's title. */
  title: z.string(),
});
export type ForeignContentPlace = z.infer<typeof foreignContentPlaceSchema>;

/**
 * The person's mark on an entry. `valid` is false once the content changed
 * after it was set: the entry counts as foreign again until it is marked
 * anew.
 */
export const foreignContentMarkSchema = z.object({
  id: idSchema,
  markedAt: isoDateTimeSchema,
  valid: z.boolean(),
});
export type ForeignContentMark = z.infer<typeof foreignContentMarkSchema>;

export const foreignContentEntrySchema = z.object({
  kind: foreignContentKindSchema,
  /** The attachment for a file, the row for an appointment or a value. */
  subjectId: idSchema,
  /** The column of an AI value; null for the other kinds. */
  propertyId: idSchema.nullable(),
  /**
   * What a person recognises it by: a file's name, an appointment's title, a
   * value's row title. A name, not content (ADR-030 addendum of issue #425).
   */
  label: z.string(),
  /** The column of an AI value. */
  column: z.string().nullable(),
  origin: untrustedOriginSchema,
  reason: foreignContentReasonSchema,
  /** A file's screening (ADR-096); null for the other kinds and for an unscreened file. */
  screening: attachmentScreeningSchema.nullable(),
  workspace: z.object({ id: idSchema, name: z.string() }),
  place: foreignContentPlaceSchema,
  /** When the content was last written, as far as the row says. */
  changedAt: isoDateTimeSchema,
  /** The content as it is now; a mark has to name it (`markForeignContentRequestSchema`). */
  fingerprint: foreignContentFingerprintSchema,
  mark: foreignContentMarkSchema.nullable(),
});
export type ForeignContentEntry = z.infer<typeof foreignContentEntrySchema>;

/** Which entries the list shows: all, the ones the person marked (a mark may have lapsed), or the ones without a mark. */
export const FOREIGN_CONTENT_STATES = ['all', 'marked', 'unmarked'] as const;
export const foreignContentStateSchema = z.enum(FOREIGN_CONTENT_STATES);
export type ForeignContentState = z.infer<typeof foreignContentStateSchema>;

export const FOREIGN_CONTENT_PAGE_SIZE = 50;

export const listForeignContentQuerySchema = z.object({
  kind: foreignContentKindSchema.optional(),
  /** Words in the name, the place or the column. */
  q: z.string().trim().max(200).optional(),
  workspaceId: idSchema.optional(),
  state: foreignContentStateSchema.default('all'),
  cursor: z
    .string()
    .regex(/^\d{1,7}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(FOREIGN_CONTENT_PAGE_SIZE),
});
export type ListForeignContentQuery = z.infer<typeof listForeignContentQuerySchema>;

export const listForeignContentResponseSchema = z.object({
  entries: z.array(foreignContentEntrySchema),
  nextCursor: z.string().nullable(),
});
export type ListForeignContentResponse = z.infer<typeof listForeignContentResponseSchema>;

/**
 * "Ist sicher" for one entry. The fingerprint is the one the list showed:
 * a content that changed since is refused (`foreign_mark_stale`), so the
 * person marks exactly what they saw.
 */
export const markForeignContentRequestSchema = z.object({
  kind: foreignContentKindSchema,
  subjectId: idSchema,
  propertyId: idSchema.nullable().default(null),
  fingerprint: foreignContentFingerprintSchema,
});
export type MarkForeignContentRequest = z.infer<typeof markForeignContentRequestSchema>;

export const revokeForeignMarkResponseSchema = z.object({ revoked: z.literal(true) });
export type RevokeForeignMarkResponse = z.infer<typeof revokeForeignMarkResponseSchema>;
