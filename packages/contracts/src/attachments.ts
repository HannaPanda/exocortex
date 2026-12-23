import { z } from 'zod';

import { attachmentTrustSchema } from './ai-trust';
import {
  attachmentTextMapSchema,
  attachmentTextMatchSchema,
  attachmentTextRangeSchema,
} from './attachment-text-map';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * MIME types accepted for uploads. The value is verified by inspecting the file
 * magic bytes on the server; the browser-provided type is only a hint.
 */
export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/zip',
  // Office and e-book documents, readable since 2026-09-20 (issue #38). Every
  // one of these is a container `detectMimeType` has to look inside: the OOXML
  // and OpenDocument families are ZIP archives and the legacy trio is an OLE
  // compound file, so all of them would otherwise be accepted as the generic
  // `application/zip` above and never be offered an extraction.
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'application/rtf',
  'application/epub+zip',
  // Media for the video and audio blocks of the editor. QuickTime is what an
  // iPhone records (issue #403); whether a browser can play it depends on the
  // codec inside, which is why the video block says so when it cannot.
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
] as const;

/**
 * Document formats the local converter reads, i.e. everything but PDF.
 *
 * PDF is deliberately absent: it has its own chain of engines behind its own
 * settings, because only that chain can read a scan. The split is what this
 * list is for -- see `attachmentTextEngine`.
 */
export const OFFICE_ATTACHMENT_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'application/rtf',
  'application/epub+zip',
  'text/csv',
] as const;

/**
 * Which engine, if any, can read the text of a file with this MIME type.
 *
 * One predicate rather than a `=== 'application/pdf'` in each of the four
 * places that used to ask: the upload that decides whether to enqueue an
 * extraction, the read that decides whether to start one, the forced
 * re-extraction and the human correction. They disagreeing is what would make
 * a docx show an empty text bar it can never fill.
 */
export function attachmentTextEngine(mimeType: string): 'pdf' | 'office' | null {
  if (mimeType === 'application/pdf') return 'pdf';
  return (OFFICE_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType) ? 'office' : null;
}

export const attachmentMimeTypeSchema = z.enum(ALLOWED_ATTACHMENT_MIME_TYPES);
export type AttachmentMimeType = z.infer<typeof attachmentMimeTypeSchema>;

export const attachmentSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  documentId: idSchema.nullable(),
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().nonnegative(),
  createdById: idSchema,
  createdAt: isoDateTimeSchema,
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** A file in the trash (issue #413). */
export const deletedFileSchema = attachmentSchema.extend({
  /** The page it hung on, or null for a file that hung on none. */
  documentTitle: z.string().nullable(),
  deletedAt: isoDateTimeSchema,
  deletedBy: z.object({ id: idSchema, name: z.string() }).nullable(),
});
export type DeletedFile = z.infer<typeof deletedFileSchema>;

export const deletedFilesRequestSchema = z.object({
  /** Only the files of this page. Names the page's own grant as the way in. */
  documentId: idSchema.optional(),
});
export type DeletedFilesRequest = z.infer<typeof deletedFilesRequestSchema>;

/** Answer of `GET /api/workspaces/:workspaceId/trash/files`, newest first. */
export const deletedFilesResponseSchema = z.object({
  files: z.array(deletedFileSchema),
  /** True when there are more than one answer carries. */
  truncated: z.boolean(),
  /** What the listed files take up; they count against the storage limit. */
  totalBytes: z.number().nonnegative(),
  /** Days until a file leaves the trash for good; 0 keeps it until somebody deletes it. */
  retentionDays: z.number().int().nonnegative(),
});
export type DeletedFilesResponse = z.infer<typeof deletedFilesResponseSchema>;

/**
 * Where a restored file can be seen: `shown` where the page still named it,
 * `cell` in its database column, `cover` as the page's cover, `appended` at the
 * end of the page because nothing named it any more, `none` when it hangs on no
 * page or on one that could not be written.
 */
export const restoredFilePlaceSchema = z.enum(['shown', 'cell', 'cover', 'appended', 'none']);
export type RestoredFilePlace = z.infer<typeof restoredFilePlaceSchema>;

export const restoreFileResponseSchema = z.object({
  attachment: attachmentSchema,
  place: restoredFilePlaceSchema,
});
export type RestoreFileResponse = z.infer<typeof restoreFileResponseSchema>;

/**
 * The address a file is embedded from, and the only one that works on a page.
 *
 * Same-origin, so the Content Security Policy in `apps/web/next.config.ts`
 * (`img-src 'self' blob: data:`) lets the browser load it, and stable, so it is
 * still the right address next year. The browser has always built this string
 * for itself; naming it here is what lets an agent embed a picture without
 * inventing the route (issue #117).
 */
export function attachmentDownloadPath(attachmentId: string): string {
  return `/api/attachments/${attachmentId}/download`;
}

/**
 * How long a direct storage address stays valid (issue #272, ADR-126). Long
 * enough to start a download, short enough that an address somebody kept
 * after their grant was withdrawn soon opens nothing: the storage checks the
 * expiry when a request starts, so a download begun in time runs to its end.
 */
export const ATTACHMENT_DIRECT_URL_TTL_SECONDS = 300;

/**
 * The browser's "save this file" address: the same route, answered with a
 * redirect to a short-lived signed storage address after the reader's
 * access was checked, so the bytes come straight from the storage
 * (issue #272, ADR-126). Never embedded in a page: a page keeps
 * `attachmentDownloadPath`, which stays valid.
 */
export function attachmentDirectDownloadPath(attachmentId: string): string {
  return `${attachmentDownloadPath(attachmentId)}?direct=1`;
}

/**
 * Answer of `GET /api/attachments/:attachmentId/download-url`: a signed
 * address straight to the storage, for a script or a client that wants the
 * bytes without them passing through the API. It answers `Range` itself.
 */
export const attachmentDownloadUrlResponseSchema = z.object({
  attachmentId: idSchema,
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().nonnegative(),
  /** Carries its signature: a secret until `expiresAt`, never written anywhere. */
  url: z.string(),
  expiresAt: isoDateTimeSchema,
});
export type AttachmentDownloadUrlResponse = z.infer<typeof attachmentDownloadUrlResponseSchema>;

export const uploadAttachmentResponseSchema = z.object({
  attachment: attachmentSchema,
  /**
   * A presigned object-storage URL, for a client that wants the bytes right
   * now without going through the API again. It points at a foreign origin and
   * expires in five minutes, so it must never be written into a page: that
   * combination is CSP-blocked immediately and dead shortly after (issue #117).
   */
  downloadUrl: z.string(),
  /** `attachmentDownloadPath`: the address that belongs in a page's Markdown. */
  embedUrl: z.string(),
});
export type UploadAttachmentResponse = z.infer<typeof uploadAttachmentResponseSchema>;

/**
 * Multipart form fields accepted alongside the binary part. Storage object keys
 * are always derived server-side; clients cannot choose them.
 */
export const uploadAttachmentFieldsSchema = z.object({
  documentId: idSchema.optional(),
});
export type UploadAttachmentFields = z.infer<typeof uploadAttachmentFieldsSchema>;

/**
 * Body of `POST /api/workspaces/:workspaceId/attachments/from-url` (issue #117).
 *
 * The missing step between "an agent holds the address of a picture" and "the
 * picture is on a page". Without it the only route into the workspace is
 * Base64 through the tool call, which an agent that never had the bytes cannot
 * produce -- so it links the foreign host instead, and the reader sees a broken
 * image.
 *
 * The address goes through the same check as every other fetch this deployment
 * performs on somebody else's behalf (`checkPublicAddress`, ADR-033), before
 * the request is made and again after each redirect.
 */
/**
 * A FILES column of the row `documentId` is (issue #245). With it the file
 * goes into that cell: it hangs on the row's page like any of its files, but
 * it is not part of the page's text, and it is collected once the cell stops
 * naming it. Without it a file only hangs on the page.
 *
 * One optional field on every upload rather than a route per target, so the
 * browser's cell, an agent's Base64 or URL upload and an upload ticket all
 * take the same path through the same checks.
 */
export const uploadPropertyTargetSchema = idSchema
  .nullable()
  .default(null)
  .describe(
    'Optional: die Kennung einer Dateien-Spalte (Typ FILES) der Datenbank, deren Zeile documentId ist. ' +
      'Dann landet die Datei in dieser Zelle der Zeile, nicht im Text der Seite; mehrere Uploads ' +
      'hängen sich hinten an. documentId muss dann die Zeile sein.',
  );

export const uploadAttachmentFromUrlRequestSchema = z.object({
  url: z.string().url().max(2048),
  documentId: idSchema.nullable().default(null),
  /** Overrides the name derived from the address. The extension is still the file's. */
  filename: z.string().min(1).max(255).nullable().default(null),
  propertyId: uploadPropertyTargetSchema,
});
export type UploadAttachmentFromUrlRequest = z.infer<typeof uploadAttachmentFromUrlRequestSchema>;

/**
 * How long an upload ticket stays redeemable (ADR-064). Ten minutes: long
 * enough for an agent to mint one, write a script and run it, short enough
 * that a secret left in a log is worthless by the time anybody reads it.
 */
export const UPLOAD_TICKET_TTL_SECONDS = 600;

/**
 * Body of `POST /api/workspaces/:workspaceId/attachments/upload-tickets`.
 * The same target fields as the URL upload: where the file lands and, if the
 * caller wants, what it is called.
 *
 * Unlike there, the page is required. A file belongs to the page it hangs
 * off: deleting that page for good deletes the file with it, and that is the
 * only thing that ever collects one. A file hanging off no page is reachable
 * from no screen and removed by nothing, so a ticket that left the page out
 * produced exactly that the first time an agent used it. The browser has
 * never uploaded without one either.
 */
export const createUploadTicketRequestSchema = z.object({
  documentId: idSchema,
  /** Overrides the name the upload carries. The extension is still the file's. */
  filename: z.string().min(1).max(255).nullable().default(null),
  propertyId: uploadPropertyTargetSchema,
});
export type CreateUploadTicketRequest = z.infer<typeof createUploadTicketRequestSchema>;

/**
 * Where a ticket stands. `open` can still be redeemed; `used` produced a file
 * (`attachmentId`, `embedUrl`); `expired` was never used in time. A ticket
 * whose upload is running right now reads as `used` without a file yet.
 */
export const UPLOAD_TICKET_STATES = ['open', 'used', 'expired'] as const;
export const uploadTicketStateSchema = z.enum(UPLOAD_TICKET_STATES);
export type UploadTicketState = z.infer<typeof uploadTicketStateSchema>;

export const uploadTicketSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  documentId: idSchema.nullable(),
  filename: z.string().nullable(),
  /** The FILES column the file goes into, when the ticket names one (issue #245). */
  propertyId: idSchema.nullable(),
  state: uploadTicketStateSchema,
  expiresAt: z.string(),
  usedAt: z.string().nullable(),
  attachmentId: idSchema.nullable(),
  /** `attachmentDownloadPath` of the file, once there is one. */
  embedUrl: z.string().nullable(),
  createdAt: z.string(),
});
export type UploadTicket = z.infer<typeof uploadTicketSchema>;

export const createUploadTicketResponseSchema = z.object({
  ticket: uploadTicketSchema,
  /**
   * The address to POST the file to, as `multipart/form-data` with one file
   * part. Carries the secret, is shown exactly once, and works for one upload.
   * The answer to that POST is an ordinary `UploadAttachmentResponse`.
   */
  uploadUrl: z.string(),
});
export type CreateUploadTicketResponse = z.infer<typeof createUploadTicketResponseSchema>;

export const uploadTicketResponseSchema = z.object({ ticket: uploadTicketSchema });
export type UploadTicketResponse = z.infer<typeof uploadTicketResponseSchema>;

/**
 * Raster formats `GET /api/attachments/:id/image` hands over as pixels
 * (issue #204).
 *
 * SVG is absent on purpose: it is a document that can carry script, not a
 * bitmap (issue #177), and rasterizing somebody's SVG on the server would put
 * an XML parser and a renderer in front of foreign input for a picture an
 * agent can just as well download through a ticket.
 */
export const ATTACHMENT_IMAGE_SOURCE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

/**
 * What the image read answers with. The three formats every multimodal model
 * this deployment talks to accepts; a GIF (first frame) and an AVIF are
 * re-encoded as PNG.
 */
export const ATTACHMENT_IMAGE_OUTPUT_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export function isAttachmentImageSource(mimeType: string): boolean {
  return (ATTACHMENT_IMAGE_SOURCE_MIME_TYPES as readonly string[]).includes(mimeType);
}

/**
 * Longest edge the image read returns unless asked otherwise. 1568 pixels is
 * where the large vision models stop gaining detail and start scaling down on
 * their side, so anything above it is bandwidth and tokens for nothing.
 */
export const ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE = 1_568;
/** The most a caller may ask for: the size of a stored preview (`image-preview.ts`). */
export const ATTACHMENT_IMAGE_MAX_EDGE = 2_048;
export const ATTACHMENT_IMAGE_MIN_EDGE = 64;

/**
 * The most bytes one image answer carries before Base64. Base64 adds a third,
 * which lands just under the five megabytes a model provider accepts per image,
 * and keeps a single tool answer from swallowing a context window.
 */
export const ATTACHMENT_IMAGE_MAX_BYTES = 3_750_000;

/** Query of `GET /api/attachments/:attachmentId/image`. */
export const attachmentImageQuerySchema = z.object({
  maxEdge: z.coerce
    .number()
    .int()
    .min(ATTACHMENT_IMAGE_MIN_EDGE)
    .max(ATTACHMENT_IMAGE_MAX_EDGE)
    .default(ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE),
});
export type AttachmentImageQuery = z.infer<typeof attachmentImageQuerySchema>;

/**
 * An image attachment as pixels (issue #204).
 *
 * JSON with the bytes as Base64 rather than the stream the download route
 * sends, because every tool reaches the domain through a JSON API (ADR-014)
 * and an MCP image content element is Base64 anyway. The original stays where
 * it is: an image small enough is passed through byte for byte, so a
 * screenshot diff keeps every pixel, and one that is too large is scaled down
 * and says so in `resized`.
 */
export const attachmentImageResponseSchema = z.object({
  attachmentId: idSchema,
  documentId: idSchema.nullable(),
  filename: z.string(),
  /** The stored file. */
  sourceMimeType: z.string(),
  sourceByteSize: z.number().int().nonnegative(),
  originalWidth: z.number().int().positive(),
  originalHeight: z.number().int().positive(),
  /** What `data` holds. */
  mimeType: z.enum(ATTACHMENT_IMAGE_OUTPUT_MIME_TYPES),
  byteSize: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** True when `data` is not the stored file: scaled down, or re-encoded. */
  resized: z.boolean(),
  data: z.string(),
});
export type AttachmentImageResponse = z.infer<typeof attachmentImageResponseSchema>;

/**
 * How long a download ticket stays redeemable (issue #204). The same ten
 * minutes as an upload ticket, for the same reason.
 */
export const DOWNLOAD_TICKET_TTL_SECONDS = 600;

export const downloadTicketSchema = z.object({
  id: idSchema,
  attachmentId: idSchema,
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().nonnegative(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type DownloadTicket = z.infer<typeof downloadTicketSchema>;

/** Answer of `POST /api/attachments/:attachmentId/download-tickets`. */
export const createDownloadTicketResponseSchema = z.object({
  ticket: downloadTicketSchema,
  /**
   * The address to GET the file from, once. Carries the secret and is shown
   * exactly once. Not an embed address: a page uses `attachmentDownloadPath`.
   */
  downloadUrl: z.string(),
});
export type CreateDownloadTicketResponse = z.infer<typeof createDownloadTicketResponseSchema>;

/**
 * Why an attachment's text could not be read, as a code each reader words in
 * its own language (issue #98): the engine is switched off, the file is over
 * the size limit, it has no text, or the office converter refused it for a
 * reason that names the file. `failed` is a job that ran out of retries.
 */
export const ATTACHMENT_TEXT_ERROR_CODES = [
  'pdfDisabled',
  /** Only a hosted reader is set up, and nobody here may pay for it (issue #418). */
  'ownKeyRequired',
  'officeDisabled',
  'tooLarge',
  'noTextLayer',
  'empty',
  'unsupported',
  'malformed',
  'encrypted',
  'missingPart',
  'resourceLimit',
  'needsOcr',
  'failed',
  /**
   * The text engine stayed unreachable, timed out or answered with an error
   * for 24 hours (issue #384). Not a fact about the file: trying again once
   * the engine is back reads it.
   */
  'extractorUnavailable',
] as const;
export type AttachmentTextErrorCode = (typeof ATTACHMENT_TEXT_ERROR_CODES)[number];

export function isAttachmentTextErrorCode(value: unknown): value is AttachmentTextErrorCode {
  return (ATTACHMENT_TEXT_ERROR_CODES as readonly unknown[]).includes(value);
}

/** State machine for the cached text extraction of an attachment (D6). */
export const attachmentTextStatusSchema = z.enum(['not_applicable', 'pending', 'ready', 'failed']);
export type AttachmentTextStatus = z.infer<typeof attachmentTextStatusSchema>;

/**
 * What an extraction engine could tell about the document.
 *
 * Every field but `extractor` is nullable because the engines see different
 * things: the hosted `pdf-text` plugin reports the PDF's own metadata
 * dictionary (title, author, dates) and nothing about layout, while Docling
 * reports layout (pages, tables, pictures, whether OCR ran) and nothing from
 * the metadata dictionary. When the chain tries both, the result is the union.
 * A null therefore means "no engine could tell", never "zero".
 *
 * Several fields describe a paginated document and stay null for the office
 * formats the local converter reads: a docx has no page count until something
 * lays it out, and nothing in the OOXML file says how many pages Word would
 * have drawn. That is the same "could not tell" the PDF engines already
 * express, which is why this is one schema and not two.
 */
export const documentTextMetadataSchema = z.object({
  /** Engine whose text was kept, e.g. `openrouter`, `docling` or `anydoc`. */
  extractor: z.string(),
  title: z.string().nullable().default(null),
  author: z.string().nullable().default(null),
  creator: z.string().nullable().default(null),
  producer: z.string().nullable().default(null),
  createdAt: isoDateTimeSchema.nullable().default(null),
  modifiedAt: isoDateTimeSchema.nullable().default(null),
  pageCount: z.number().int().nonnegative().nullable().default(null),
  tableCount: z.number().int().nonnegative().nullable().default(null),
  pictureCount: z.number().int().nonnegative().nullable().default(null),
  /** The engine's own confidence in the conversion, 0 to 1. */
  confidence: z.number().min(0).max(1).nullable().default(null),
  /** Whether OCR contributed text, i.e. the document had bitmap content. */
  ocrUsed: z.boolean().nullable().default(null),
});
export type DocumentTextMetadata = z.infer<typeof documentTextMetadataSchema>;

/**
 * Extracted text is capped here. Five million characters since issue #384
 * (ADR-110): the whole text has to arrive, and only an unthinkably large
 * document is cut, visibly, naming the page it ends on
 * (`truncatedAfterPage`). It used to be 400,000, which a long book or a big
 * scan reached without anybody noticing. Nobody reads that much at once: the
 * text is read through its map (ADR-101). Shared between the worker (which
 * cuts the text) and the API (which caps a human correction to the same
 * length), so the two limits cannot drift.
 */
export const ATTACHMENT_TEXT_MAX_CHARS = 5_000_000;

/**
 * How much of a page's attachments may reach its search projection (issue #101).
 *
 * The full text stays on the attachment row, which is what the reading routes
 * and the AI serve. What goes into `document_search_index.plainText` is a
 * copy, and a page carrying five 400,000-character PDFs would otherwise put two
 * million characters into one `tsvector` -- past PostgreSQL's one-megabyte
 * limit, at which point indexing the page fails outright rather than indexing
 * less of it. Measured for issue #384: five million characters of text make a
 * `tsvector` of about 3.8 MB, so the search cannot follow the stored text up
 * to its cap without an index of its own per attachment passage. Since issue
 * #387 (ADR-112) that index exists: whatever of a file's text does not fit
 * here goes into `attachment_search_passage`, cut into passages that each stay
 * far below the limit, so the search sees the whole text. This budget now only
 * says how much of it sits in the page's own projection, where a hit is
 * ranked and located like the page's text. It is per page and shared by its
 * attachments, oldest first.
 */
export const ATTACHMENT_SEARCH_TEXT_MAX_CHARS = 200_000;

/**
 * Records that a person edited the extracted text by hand (issue #2).
 *
 * Deliberately metadata only, no text: this rides along on the lightweight
 * `.../text/info` read too, so a block can show "von Hand korrigiert" without
 * pulling the correction itself.
 */
export const attachmentTextCorrectionSchema = z.object({
  editedAt: isoDateTimeSchema,
  editedById: idSchema,
});
export type AttachmentTextCorrection = z.infer<typeof attachmentTextCorrectionSchema>;

export const attachmentTextResponseSchema = z.object({
  attachmentId: idSchema,
  filename: z.string(),
  mimeType: z.string(),
  status: attachmentTextStatusSchema,
  /**
   * The version every reader sees: the human correction when there is one,
   * the machine result otherwise. `exo_attachment_read_text` returns exactly
   * this field, so a correction the AI cannot see would defeat its own point.
   */
  text: z.string().nullable(),
  /**
   * The machine result on its own, regardless of whether a correction exists.
   * Lets the correction dialog show what the engine actually produced next to
   * what a person changed it to.
   */
  machineText: z.string().nullable(),
  /** Present once a person has corrected the text; absent otherwise. */
  correction: attachmentTextCorrectionSchema.nullable(),
  /** True when `machineText` was cut off at `ATTACHMENT_TEXT_MAX_CHARS`. */
  truncated: z.boolean(),
  /**
   * Since when a `pending` file has been waiting for a text engine that
   * failed (issue #384): unreachable, timed out or answering with an error.
   * The worker keeps trying for 24 hours and then reports `failed` with
   * `extractorUnavailable`. Null when nothing waits.
   */
  waitingSince: isoDateTimeSchema.nullable().default(null),
  /**
   * The last page the stored machine text still reaches when it was cut
   * (issue #384): "the PDF is too large, its text ends after page X". Null
   * when nothing was cut, when the engine knew no pages, and for a
   * correction, which is a person's text and has no pages.
   */
  truncatedAfterPage: z.number().int().positive().nullable().default(null),
  /** Null until an extraction succeeded, and for engines that report nothing. */
  metadata: documentTextMetadataSchema.nullable(),
  extractedAt: isoDateTimeSchema.nullable(),
  /** The English detail of a failure, for a log or a person debugging it. */
  error: z.string().nullable(),
  /** Why it failed, as a code to word; null for a row from before the codes. */
  errorCode: z.enum(ATTACHMENT_TEXT_ERROR_CODES).nullable(),
  /**
   * Whether the caller's own AI runs may read this text and keep writing
   * (ADR-096): computed for the caller, from who uploaded the file, who
   * corrected it, where it came from and what the screening found. Never a
   * request parameter.
   */
  trust: attachmentTrustSchema,
});
export type AttachmentTextResponse = z.infer<typeof attachmentTextResponseSchema>;

/**
 * Query of `GET /api/attachments/:id/text` (issue #133, ADR-101).
 *
 * All optional, and a request naming none of them is answered exactly as
 * before: the whole text, which is what the correction dialog reads. An agent
 * names a budget, and then a text over it answers with its map instead of a
 * prefix (ADR-056); pages or characters name the stretch to read, the way the
 * map's entries address it.
 */
export const attachmentTextReadQuerySchema = z.object({
  maxChars: z.coerce.number().int().min(200).max(ATTACHMENT_TEXT_MAX_CHARS).optional(),
  maxEntries: z.coerce.number().int().min(4).max(200).optional(),
  fromPage: z.coerce.number().int().min(1).max(100_000).optional(),
  toPage: z.coerce.number().int().min(1).max(100_000).optional(),
  fromChar: z.coerce.number().int().min(0).max(ATTACHMENT_TEXT_MAX_CHARS).optional(),
  toChar: z.coerce.number().int().min(0).max(ATTACHMENT_TEXT_MAX_CHARS).optional(),
  /** A word or phrase: the answer is where it stands in the stretch, not the text. */
  find: z.string().trim().min(2).max(200).optional(),
});
export type AttachmentTextReadQuery = z.infer<typeof attachmentTextReadQuerySchema>;

/**
 * What `GET /api/attachments/:id/text` answers: the text response plus where
 * the answer sits in the text.
 *
 * For a request without budget or range, `view` is `content`, `map` and
 * `range` are null, and `text` is the whole text as before. With either,
 * `text` is the stretch read (empty when `view` is `map`, never a prefix) and
 * `machineText` is null, because the point of asking is not to receive
 * five million characters.
 */
// The added fields default to "the whole text" so a reader one deploy ahead of
// the API, or behind it, still parses the answer as what it was before.
export const attachmentTextReadResponseSchema = attachmentTextResponseSchema.extend({
  view: z.enum(['content', 'map', 'matches']).default('content'),
  map: attachmentTextMapSchema.nullable().default(null),
  /** For `find`: where it stands, at most `ATTACHMENT_TEXT_FIND_MAX_MATCHES`. */
  matches: z.array(attachmentTextMatchSchema).nullable().default(null),
  matchCount: z.number().int().nonnegative().nullable().default(null),
  range: attachmentTextRangeSchema.nullable().default(null),
  /** Length of the effective text; null when there is none. */
  totalChars: z.number().int().nonnegative().nullable().default(null),
  /**
   * Pages whose start the extraction knew, for the effective text: null for a
   * correction (a person may have moved text between pages), an office file
   * and a row extracted before pages were kept.
   */
  pages: z.number().int().positive().nullable().default(null),
  /**
   * Pages among them whose start could not be placed (issue #378): their text
   * is read with the page before. Empty when every page was placed or none is
   * known; a reader compares `pages` with `metadata.pageCount` for the latter.
   */
  unplacedPages: z.array(z.number().int().positive()).default([]),
});
export type AttachmentTextReadResponse = z.infer<typeof attachmentTextReadResponseSchema>;

/**
 * The same answer without the two fields that can be five million characters long.
 *
 * A rendered PDF block wants the page count, the title and whether a
 * correction exists, which together are a few dozen bytes; `text` and
 * `machineText` next to them can each be five million characters. Every PDF on a
 * page would pull all of that just to draw a one-line header, so the two
 * reads are separate. This one is also side-effect free: reading it never
 * starts an extraction, because a render must not enqueue work.
 */
export const attachmentTextInfoResponseSchema = attachmentTextResponseSchema.omit({
  text: true,
  machineText: true,
});
export type AttachmentTextInfoResponse = z.infer<typeof attachmentTextInfoResponseSchema>;

/**
 * Body of `PATCH /api/attachments/:id/text`.
 *
 * `text: null` clears an existing correction, reverting the effective text to
 * the machine result -- the explicit "discard my correction" the concept
 * asked for, rather than an empty string silently meaning the same thing.
 */
export const attachmentTextCorrectionInputSchema = z.object({
  text: z.string().max(ATTACHMENT_TEXT_MAX_CHARS).nullable(),
});
export type AttachmentTextCorrectionInput = z.infer<typeof attachmentTextCorrectionInputSchema>;

/**
 * Images that can be cropped, turned and mirrored (issue #311). GIF is absent
 * because a single-frame edit would quietly drop an animation, SVG because it
 * is a document rather than pixels (issue #177).
 */
export const EDITABLE_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
] as const;

export function isEditableImage(mimeType: string): boolean {
  return (EDITABLE_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);
}

/** Quarter turns clockwise; anything else would need a background colour. */
export const IMAGE_EDIT_ROTATIONS = [0, 90, 180, 270] as const;
export type ImageEditRotation = (typeof IMAGE_EDIT_ROTATIONS)[number];

/** Rounding slack for a crop whose edges were computed in floating point. */
const CROP_EPSILON = 1e-6;

/**
 * A crop as fractions of the turned and mirrored picture, so one rectangle
 * means the same on the 2048-pixel preview the browser shows, the scaled copy
 * an agent looked at and the original the server cuts.
 */
export const imageEditCropSchema = z
  .object({
    x: z.number().min(0).max(1).describe('Linker Rand, Anteil der Bildbreite (0 bis 1).'),
    y: z.number().min(0).max(1).describe('Oberer Rand, Anteil der Bildhöhe (0 bis 1).'),
    width: z.number().gt(0).max(1).describe('Breite als Anteil der Bildbreite.'),
    height: z.number().gt(0).max(1).describe('Höhe als Anteil der Bildhöhe.'),
  })
  .refine((crop) => crop.x + crop.width <= 1 + CROP_EPSILON, {
    message: 'The crop reaches past the right edge',
    path: ['width'],
  })
  .refine((crop) => crop.y + crop.height <= 1 + CROP_EPSILON, {
    message: 'The crop reaches past the bottom edge',
    path: ['height'],
  });
export type ImageEditCrop = z.infer<typeof imageEditCropSchema>;

/**
 * Body of `POST /api/attachments/:attachmentId/edit` (issue #311).
 *
 * Applied in one fixed order, which is the order a person sees them in: turn
 * clockwise, then mirror, then cut. The original stays as it is; the answer
 * is a new attachment on the same page.
 */
export const editImageFieldsSchema = z.object({
  rotate: z
    .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
    .default(0)
    .describe('Drehung im Uhrzeigersinn in Grad: 0, 90, 180 oder 270.'),
  flipHorizontal: z.boolean().default(false).describe('Links und rechts spiegeln.'),
  flipVertical: z.boolean().default(false).describe('Oben und unten spiegeln.'),
  crop: imageEditCropSchema
    .nullable()
    .default(null)
    .describe('Ausschnitt nach Drehen und Spiegeln; null behält das ganze Bild.'),
});

/** An edit that changes nothing would store a second copy of the same picture. */
export function changesImage(edit: z.output<typeof editImageFieldsSchema>): boolean {
  return edit.rotate !== 0 || edit.flipHorizontal || edit.flipVertical || edit.crop !== null;
}

export const editImageRequestSchema = editImageFieldsSchema.refine(changesImage, {
  message: 'Nothing to change: name a rotation, a mirror or a crop',
});
export type EditImageRequest = z.infer<typeof editImageRequestSchema>;
export type EditImageRequestInput = z.input<typeof editImageRequestSchema>;

/** The new attachment, plus where it came from and how large it turned out. */
export const editImageResponseSchema = uploadAttachmentResponseSchema.extend({
  sourceAttachmentId: idSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type EditImageResponse = z.infer<typeof editImageResponseSchema>;
