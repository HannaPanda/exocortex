import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * A person's export of their own data (issue #150, ADR-128).
 *
 * The browser, the built-in AI and an MCP client all start one, read how far
 * it got and fetch the archive the same way: `POST /api/me/data-exports`,
 * `GET /api/me/data-exports[/:id]` and the download route the answer names.
 * The archive is a ZIP the worker writes into the object storage; what it
 * holds is described in `docs/privacy-data-lifecycle.md`.
 */

export const ACCOUNT_EXPORT_STATUSES = [
  'pending',
  'running',
  'ready',
  'failed',
  'expired',
] as const;
export const accountExportStatusSchema = z.enum(ACCOUNT_EXPORT_STATUSES);
export type AccountExportStatus = z.infer<typeof accountExportStatusSchema>;

/** How long a finished archive can be downloaded before it is deleted: a week. */
export const ACCOUNT_EXPORT_RETENTION_HOURS = 7 * 24;

/** How long the row stays as a receipt after its archive is gone, in days. */
export const ACCOUNT_EXPORT_RECEIPT_DAYS = 30;

/** How many exports one person may ask for in 24 hours. */
export const ACCOUNT_EXPORT_DAILY_LIMIT = 5;

/**
 * The version of the archive's layout, written into its `manifest.json`. A
 * reader that understands version 1 can rely on every file it names.
 * Version 2 (issue #150, stage 4) keeps every file of version 1 and adds the
 * manifest's `index`, the files of the further categories, and `access` on
 * each entry of `pages.json`.
 */
export const ACCOUNT_EXPORT_FORMAT_VERSION = 2;

/**
 * An export still in the queue or in the worker this long after it was asked
 * for has lost its worker: `prune-account-exports` closes it with
 * `worker_lost`. Generous, because pages are read at 150 a minute and the
 * queue runs one export at a time.
 */
export const ACCOUNT_EXPORT_STALE_MINUTES = 6 * 60;

/** Why an export failed. `failed` is anything the worker could not name. */
export const ACCOUNT_EXPORT_ERROR_CODES = ['worker_lost', 'too_large', 'failed'] as const;

export const accountExportSchema = z.object({
  id: idSchema,
  status: accountExportStatusSchema,
  requestedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** When the archive is deleted; `null` until it is ready. */
  expiresAt: z.string().nullable(),
  byteSize: z.number().int().nonnegative().nullable(),
  /** How many entries of each kind the archive carries, once it is ready. */
  counts: z.record(z.string(), z.number().int().nonnegative()).nullable(),
  errorCode: z.string().nullable(),
  /**
   * Where the archive is fetched while it is ready, relative to the
   * deployment's address; `null` otherwise. The route answers only the
   * export's owner, with a session cookie or an unconfined bearer token.
   */
  downloadPath: z.string().nullable(),
});
export type AccountExport = z.infer<typeof accountExportSchema>;

export const accountExportListResponseSchema = z.object({
  exports: z.array(accountExportSchema),
  /** How many more exports may be asked for in the current 24 hours. */
  remainingToday: z.number().int().nonnegative(),
});
export type AccountExportListResponse = z.infer<typeof accountExportListResponseSchema>;
