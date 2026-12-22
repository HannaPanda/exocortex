import { z } from 'zod';

import { aiUsageCostSchema, aiUsageTokensSchema } from './admin';
import {
  AI_CONNECTION_PROVIDERS,
  AI_CONNECTION_STATUSES,
  PERSONAL_ROUTE_MAX_CONNECTIONS,
  PERSONAL_ROUTE_PURPOSES,
  USER_CONNECTION_PROVIDERS,
} from './inference-connections';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * A person's own AI provider connections over the wire (issue #406, stage 2,
 * ADR-129).
 *
 * The routes live under `/api/me/ai-connections`, because a key is a
 * person's, not a workspace's: no workspace role, no share and no admin reach
 * reaches one. A secret travels in exactly one direction. It is handed in to
 * create a connection, to replace its key or to test one, and no answer has a
 * field that could carry it back: what is ever shown again is the last four
 * characters (`hint`).
 */

export const aiConnectionProviderSchema = z.enum(AI_CONNECTION_PROVIDERS);
export const userConnectionProviderSchema = z.enum(USER_CONNECTION_PROVIDERS);
export const aiConnectionStatusSchema = z.enum(AI_CONNECTION_STATUSES);
export const personalRoutePurposeSchema = z.enum(PERSONAL_ROUTE_PURPOSES);

/**
 * A key as a person types or pastes it. Bounded so a pasted document is
 * refused rather than stored, and trimmed: a trailing newline from a password
 * manager is not part of the key.
 */
export const aiConnectionSecretSchema = z.string().trim().min(8).max(4096);

export const aiConnectionLabelSchema = z.string().trim().min(1).max(120);

export const aiConnectionSchema = z.object({
  id: idSchema,
  provider: aiConnectionProviderSchema,
  /** What the person calls it; never part of a decision. */
  label: z.string(),
  status: aiConnectionStatusSchema,
  /** The last four characters of the key, or empty for a key too short to show any. */
  hint: z.string(),
  /** The purposes the connection is released for (`INFERENCE_PURPOSES`). */
  purposes: z.array(z.string()),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  /** When a call last paid with it; null for never. */
  lastUsedAt: isoDateTimeSchema.nullable(),
  /** When it last stopped being `ACTIVE`; null while it never did. */
  statusChangedAt: isoDateTimeSchema.nullable(),
});
export type AiConnection = z.infer<typeof aiConnectionSchema>;

/** One purpose's order: the connection that answers first, then the ones that step in. */
export const aiConnectionRouteSchema = z.object({
  purpose: personalRoutePurposeSchema,
  connectionIds: z.array(idSchema).max(PERSONAL_ROUTE_MAX_CONNECTIONS),
});
export type AiConnectionRoute = z.infer<typeof aiConnectionRouteSchema>;

export const aiConnectionListResponseSchema = z.object({
  connections: z.array(aiConnectionSchema),
  routes: z.array(aiConnectionRouteSchema),
  /**
   * Whether this deployment can store a key at all: without a usable
   * `CREDENTIAL_ENCRYPTION_KEY` creating and replacing are refused.
   */
  available: z.boolean(),
});
export type AiConnectionListResponse = z.infer<typeof aiConnectionListResponseSchema>;

export const createAiConnectionRequestSchema = z.object({
  provider: userConnectionProviderSchema,
  /** Defaults to the provider's name. */
  label: aiConnectionLabelSchema.optional(),
  secret: aiConnectionSecretSchema,
});
export type CreateAiConnectionRequest = z.infer<typeof createAiConnectionRequestSchema>;

/**
 * What can change on a connection. A new `secret` replaces the key, and a
 * replaced key starts unused. `status` switches it off (`DISABLED`) or on again
 * (`ACTIVE`); `REVOKED` is final and deleting is the way to withdraw a key.
 */
export const updateAiConnectionFieldsSchema = z.object({
  label: aiConnectionLabelSchema.optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  secret: aiConnectionSecretSchema.optional(),
});

/** True when an update names nothing to change. */
export function aiConnectionUpdateIsEmpty(
  update: z.infer<typeof updateAiConnectionFieldsSchema>,
): boolean {
  return update.label === undefined && update.status === undefined && update.secret === undefined;
}

export const updateAiConnectionRequestSchema = updateAiConnectionFieldsSchema.refine(
  (update) => !aiConnectionUpdateIsEmpty(update),
  { message: 'Name at least one of label, status and secret' },
);
export type UpdateAiConnectionRequest = z.infer<typeof updateAiConnectionRequestSchema>;

export const aiConnectionResponseSchema = z.object({ connection: aiConnectionSchema });
export type AiConnectionResponse = z.infer<typeof aiConnectionResponseSchema>;

export const deleteAiConnectionResponseSchema = z.object({
  deleted: z.literal(true),
  id: idSchema,
});
export type DeleteAiConnectionResponse = z.infer<typeof deleteAiConnectionResponseSchema>;

/** A key to try before it is stored, with the provider it is for. */
export const testAiConnectionRequestSchema = z.object({
  provider: userConnectionProviderSchema,
  secret: aiConnectionSecretSchema,
});
export type TestAiConnectionRequest = z.infer<typeof testAiConnectionRequestSchema>;

/**
 * Why a test failed, in words a form can say:
 * `invalid_key` (401/403), `no_credits` (402), `rate_limited` (429),
 * `unreachable` (no answer, a 5xx, or an answer of the wrong shape) and
 * `not_testable` (the provider has no check that costs nothing).
 */
export const AI_CONNECTION_TEST_PROBLEMS = [
  'invalid_key',
  'no_credits',
  'rate_limited',
  'unreachable',
  'not_testable',
] as const;
export const aiConnectionTestProblemSchema = z.enum(AI_CONNECTION_TEST_PROBLEMS);
export type AiConnectionTestProblem = z.infer<typeof aiConnectionTestProblemSchema>;

/**
 * What the provider says about the account behind a key, as it said it.
 * Numbers are never invented: a field the provider did not name is null.
 * `requests` counts requests of a subscription (Synthetic), `usd` dollars of
 * credit (OpenRouter), `characters` the characters of a month (ElevenLabs).
 */
export const aiConnectionQuotaSchema = z.object({
  unit: z.enum(['requests', 'usd', 'characters']),
  limit: z.number().nonnegative().nullable(),
  used: z.number().nonnegative().nullable(),
  remaining: z.number().nullable(),
  renewsAt: isoDateTimeSchema.nullable(),
});
export type AiConnectionQuota = z.infer<typeof aiConnectionQuotaSchema>;

export const aiConnectionTestResponseSchema = z.object({
  ok: z.boolean(),
  problem: aiConnectionTestProblemSchema.nullable(),
  /** Only to the person who handed in or owns the key; null when the provider names none. */
  quota: aiConnectionQuotaSchema.nullable(),
});
export type AiConnectionTestResponse = z.infer<typeof aiConnectionTestResponseSchema>;

export const setAiConnectionRouteRequestSchema = z.object({
  connectionIds: z.array(idSchema).max(PERSONAL_ROUTE_MAX_CONNECTIONS),
});
export type SetAiConnectionRouteRequest = z.infer<typeof setAiConnectionRouteRequestSchema>;

export const aiConnectionRouteResponseSchema = z.object({ route: aiConnectionRouteSchema });
export type AiConnectionRouteResponse = z.infer<typeof aiConnectionRouteResponseSchema>;

/**
 * What one's own runs cost, by the connection that paid (issue #406, stage
 * 4). Only the caller's runs are counted, and only the caller's own
 * connections are named: a person's connection and its quota are theirs
 * alone. A run their own connection paid for keeps its line after the
 * connection is deleted, without a name (`label` null).
 */
export const myAiUsageConnectionRowSchema = z.object({
  connectionId: z.string(),
  /** Null when the connection was deleted since. */
  label: z.string().nullable(),
  provider: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  tokens: aiUsageTokensSchema,
  cost: aiUsageCostSchema,
  lastRunAt: isoDateTimeSchema.nullable(),
});
export type MyAiUsageConnectionRow = z.infer<typeof myAiUsageConnectionRowSchema>;

export const myAiUsageResponseSchema = z.object({
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  /** One line per own connection that paid for something in the window. */
  byConnection: z.array(myAiUsageConnectionRowSchema),
  /**
   * One's own runs that somebody else paid for: the workspace (`WORKSPACE`),
   * the deployment (`SYSTEM`) or nobody known (`null`, old rows and offline
   * runs). Counts and cost only; never whose connection it was.
   */
  others: z.array(
    z.object({
      scope: z.enum(['WORKSPACE', 'SYSTEM']).nullable(),
      runs: z.number().int().nonnegative(),
      cost: aiUsageCostSchema,
    }),
  ),
});
export type MyAiUsageResponse = z.infer<typeof myAiUsageResponseSchema>;
