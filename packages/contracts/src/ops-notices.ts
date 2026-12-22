import { z } from 'zod';

import { notificationKindSchema } from './notifications';
import { isoDateTimeSchema } from './primitives';

/**
 * The operational notices the deployment's admins were sent (issue #385,
 * ADR-111): the PDF text engine's outages (issue #384), answers a subscription
 * refused and OpenRouter served instead, a model the subscription does not
 * cover, a model nobody serves any more, failed memory jobs.
 *
 * Each names a message of the `push` catalogue namespace and the facts it was
 * rendered from, never a page, a prompt or an answer; `title` and `body` are
 * rendered again in the reader's language.
 */
export const opsNoticeMessages = [
  'extraction.outage',
  'extraction.recovered',
  'extraction.givenUp',
  'ops.fallbackDigest',
  'ops.memoryDigest',
  'ops.modelNotCovered',
  'ops.modelUnavailable',
] as const;
export const opsNoticeMessageSchema = z.enum(opsNoticeMessages);
export type OpsNoticeMessage = z.infer<typeof opsNoticeMessageSchema>;

export const opsNoticeSchema = z.object({
  id: z.string(),
  /** The push occasion it went out as; each is switchable per device. */
  kind: notificationKindSchema,
  message: opsNoticeMessageSchema,
  /** The model slug it is about, when it is about one. */
  model: z.string().nullable(),
  /** How many files, answers or jobs it counted; 0 when it counts nothing. */
  count: z.number().int().nonnegative(),
  /** What OpenRouter charged for the answers it counted, when it said. */
  costUsd: z.number().nonnegative().nullable(),
  sentAt: isoDateTimeSchema,
  title: z.string(),
  body: z.string(),
});
export type OpsNotice = z.infer<typeof opsNoticeSchema>;

export const opsNoticeListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type OpsNoticeListQuery = z.infer<typeof opsNoticeListQuerySchema>;

/** How many days `fallbackReasons` looks back. */
export const FALLBACK_REASON_DAYS = 30;

/**
 * Why a subscription handed a turn on (issue #147), as far as it said: too many
 * requests at once, a used-up quota, a timeout, a fault of its own, or no
 * answer at all. `unknown` are the turns counted before the status was kept.
 */
export const fallbackReasons = [
  'rate_limit',
  'quota',
  'timeout',
  'server_error',
  'no_answer',
  'unknown',
] as const;
export const fallbackReasonSchema = z.enum(fallbackReasons);
export type FallbackReason = z.infer<typeof fallbackReasonSchema>;

/** The reason behind a stored `ops_event.refusalStatus`; 0 is "never answered". */
export function fallbackReasonOf(status: number | null): FallbackReason {
  if (status === 0) return 'no_answer';
  if (status === 402) return 'quota';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  return status !== null && status >= 500 ? 'server_error' : 'unknown';
}

export const opsNoticeListResponseSchema = z.object({
  notices: z.array(opsNoticeSchema),
  /** The turns a subscription refused in the last 30 days, by reason; empty when none. */
  fallbackReasons: z.array(
    z.object({ reason: fallbackReasonSchema, count: z.number().int().positive() }),
  ),
});
export type OpsNoticeListResponse = z.infer<typeof opsNoticeListResponseSchema>;
