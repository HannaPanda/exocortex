import { z } from 'zod';

import { uploadPropertyTargetSchema } from './attachments';
import { idSchema } from './primitives';

/**
 * Large uploads straight into the storage (issue #272).
 *
 * A file above the API's own request limit goes into the object storage in
 * parts, each PUT by the client to a pre-signed address. The API starts the
 * upload, signs part addresses, reads which parts arrived and finishes it; the
 * bytes themselves never pass through it. The attachment row exists only
 * once the upload is completed, so a page never points at a file that is not
 * there.
 */

/**
 * The size from which the browser takes this way rather than the ordinary
 * upload. Below the API's request limit (25 MB), so a file near that limit
 * never meets it.
 */
export const LARGE_UPLOAD_THRESHOLD_BYTES = 20 * 1_024 * 1_024;

/** The smallest part the storage accepts, except for the last one. */
export const LARGE_UPLOAD_MIN_PART_BYTES = 16 * 1_024 * 1_024;

/** The most parts one upload may have; the storage's own limit. */
export const LARGE_UPLOAD_MAX_PARTS = 10_000;

/**
 * How long an upload stays open after the last part address was signed. A
 * day: long enough for a 10 GB file over a slow line, and a failed upload's
 * parts do not lie in the storage much longer than that.
 */
export const LARGE_UPLOAD_IDLE_SECONDS = 24 * 60 * 60;

/** How long one signed part address stays valid. */
export const LARGE_UPLOAD_PART_URL_SECONDS = 60 * 60;

/**
 * Size of each part: at least 16 MiB, larger when the file would otherwise
 * need more parts than the storage allows, always a whole number of MiB.
 */
export function largeUploadPartSize(byteSize: number): number {
  const mib = 1_024 * 1_024;
  const needed = Math.ceil(byteSize / LARGE_UPLOAD_MAX_PARTS);
  return Math.max(LARGE_UPLOAD_MIN_PART_BYTES, Math.ceil(needed / mib) * mib);
}

/** Body of `POST /api/workspaces/:workspaceId/large-uploads`. */
export const createLargeUploadRequestSchema = z.object({
  /** The page the file will hang on. Required, like an upload ticket's. */
  documentId: idSchema,
  propertyId: uploadPropertyTargetSchema,
  filename: z.string().trim().min(1).max(255),
  /** Exactly the size of the file; the parts must add up to it. */
  byteSize: z.number().int().positive(),
  /**
   * The type the client believes the file has. Only a hint for text formats,
   * which have no magic bytes; the type is read from the stored file's head.
   */
  mimeType: z.string().max(255).nullable().default(null),
});
export type CreateLargeUploadRequest = z.infer<typeof createLargeUploadRequestSchema>;

/**
 * `open` takes parts; `completed` produced a file (`attachmentId`,
 * `embedUrl`); `aborted` was cancelled, expired or refused (`failureCode`).
 */
export const LARGE_UPLOAD_STATES = ['open', 'completed', 'aborted'] as const;
export const largeUploadStateSchema = z.enum(LARGE_UPLOAD_STATES);
export type LargeUploadState = z.infer<typeof largeUploadStateSchema>;

/** Why an upload ended without a file. */
export const LARGE_UPLOAD_FAILURES = [
  'cancelled',
  'expired',
  'type_refused',
  'size_mismatch',
  'failed',
] as const;
export const largeUploadFailureSchema = z.enum(LARGE_UPLOAD_FAILURES);
export type LargeUploadFailure = z.infer<typeof largeUploadFailureSchema>;

export const largeUploadPartSchema = z.object({
  partNumber: z.number().int().positive(),
  byteSize: z.number().int().nonnegative(),
});
export type LargeUploadPart = z.infer<typeof largeUploadPartSchema>;

export const largeUploadSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  documentId: idSchema,
  propertyId: idSchema.nullable(),
  filename: z.string(),
  byteSize: z.number().int().nonnegative(),
  partSize: z.number().int().positive(),
  partCount: z.number().int().positive(),
  state: largeUploadStateSchema,
  failureCode: largeUploadFailureSchema.nullable(),
  attachmentId: idSchema.nullable(),
  /** `attachmentDownloadPath` of the file, once there is one. */
  embedUrl: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type LargeUpload = z.infer<typeof largeUploadSchema>;

export const createLargeUploadResponseSchema = z.object({
  upload: largeUploadSchema,
  /**
   * The address a part's upload address is fetched from: append the part
   * number (1 to `partCount`) and GET it, and the answer is, as plain text, a
   * pre-signed address to PUT exactly that part's bytes to. Carries the secret, is shown
   * once, and works until the upload ends. Anybody holding it can add parts,
   * never finish the upload or read anything.
   */
  partsUrl: z.string(),
});
export type CreateLargeUploadResponse = z.infer<typeof createLargeUploadResponseSchema>;

export const largeUploadResponseSchema = z.object({
  upload: largeUploadSchema,
  /**
   * The parts the storage holds, while the upload is open: what a resumed
   * upload can skip. Empty once it ended.
   */
  uploadedParts: z.array(largeUploadPartSchema),
  /** Bytes in those parts. */
  uploadedBytes: z.number().int().nonnegative(),
});
export type LargeUploadResponse = z.infer<typeof largeUploadResponseSchema>;

export const largeUploadListResponseSchema = z.object({
  uploads: z.array(largeUploadSchema),
});
export type LargeUploadListResponse = z.infer<typeof largeUploadListResponseSchema>;
