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

export const opsNoticeListResponseSchema = z.object({
  notices: z.array(opsNoticeSchema),
});
export type OpsNoticeListResponse = z.infer<typeof opsNoticeListResponseSchema>;
