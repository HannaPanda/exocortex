import { z } from 'zod';

import { type ApplicationEventType } from './events';
import { idSchema } from './primitives';

/**
 * The event stream of one AI run, for a client that holds a token rather
 * than a browser's cookie (issue #435, ADR-139).
 *
 * `GET /api/ai/runs/:runId/events` answers `text/event-stream`. Each SSE
 * message names its type in `event:` and carries in `data:` exactly the
 * envelope the browser's socket delivers (`applicationEventSchema`): the
 * same `type`, `workspaceId`, `correlationId`, `emittedAt` and `payload`.
 * Two more types belong to the stream itself and are not application
 * events: `ai.run.gap` and `ai.run.stream_closed` below.
 *
 * `ai.run.progress` carries `id: <sequence>`. A client that lost the
 * connection sends the last id back as `Last-Event-ID`, and the stream goes
 * on after it: from the deltas the API still holds in memory, without a
 * second copy of any. Where it holds none, an `ai.run.gap` says which
 * sequences are missing before the next delta arrives.
 *
 * The stream ends by itself after `ai.run.completed` or `ai.run.failed`. A
 * run that has already ended answers with that one event and ends.
 */
export const aiRunEventStreamPath = (runId: string): string =>
  `/api/ai/runs/${encodeURIComponent(runId)}/events`;

/** The application events a run's stream carries, in the browser's shape. */
export const AI_RUN_STREAM_EVENT_TYPES = [
  'ai.run.progress',
  'ai.run.phase',
  'ai.run.tool_call',
  'ai.run.reasoning',
  'ai.run.completed',
  'ai.run.failed',
] as const satisfies readonly ApplicationEventType[];

export type AiRunStreamEventType = (typeof AI_RUN_STREAM_EVENT_TYPES)[number];

/** Whether an application event of this type belongs on a run's stream. */
export function isAiRunStreamEventType(type: ApplicationEventType): type is AiRunStreamEventType {
  return (AI_RUN_STREAM_EVENT_TYPES as readonly ApplicationEventType[]).includes(type);
}

/**
 * Deltas the stream cannot deliver (issue #435).
 *
 * Sent right before the delta with `nextSequence`, when the deltas after
 * `afterSequence` and before `nextSequence` are no longer held: the
 * connection was away longer than the API keeps them, or the API restarted
 * while the run was writing. The text so far is then the run's
 * `resultText` (`GET /api/ai/runs/:runId`, the turn in flight as of the
 * worker's last heartbeat), and `ai.run.completed` carries the final answer
 * whole either way.
 */
export const aiRunStreamGapSchema = z.object({
  type: z.literal('ai.run.gap'),
  payload: z.object({
    runId: idSchema,
    /** The last sequence the client had: its `Last-Event-ID`, or 0. */
    afterSequence: z.number().int().nonnegative(),
    /** The sequence of the delta that follows this message. */
    nextSequence: z.number().int().positive(),
  }),
});
export type AiRunStreamGap = z.infer<typeof aiRunStreamGapSchema>;

/**
 * Why a stream ended before its run did, and what the client does next.
 *
 * - `reconnect`: nothing is wrong (a restart, the stream's lifetime, a
 *   client reading too slowly); connect again with `Last-Event-ID`.
 * - `credential_expired`: the token ran out; refresh it, then connect again.
 * - `credential_revoked`: the token or session was revoked; sign in again.
 * - `access_revoked`: the account no longer reaches this run.
 */
export const AI_RUN_STREAM_CLOSE_REASONS = [
  'reconnect',
  'credential_expired',
  'credential_revoked',
  'access_revoked',
] as const;
export const aiRunStreamCloseReasonSchema = z.enum(AI_RUN_STREAM_CLOSE_REASONS);
export type AiRunStreamCloseReason = z.infer<typeof aiRunStreamCloseReasonSchema>;

/** The last message of a stream that ends while its run is still going. */
export const aiRunStreamClosedSchema = z.object({
  type: z.literal('ai.run.stream_closed'),
  payload: z.object({
    runId: idSchema,
    reason: aiRunStreamCloseReasonSchema,
  }),
});
export type AiRunStreamClosed = z.infer<typeof aiRunStreamClosedSchema>;
