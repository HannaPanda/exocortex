import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * A message to oneself, on one's own channels (issue #211, ADR-135 addendum).
 *
 * `POST /api/me/notify` is how anything acting for a person tells that person
 * something on purpose: an agent whose long run is done, a script on a server
 * whose CI turned red or whose backup failed. The recipient is always the
 * credential's own account. No field names a person, a device or a chat, so
 * a leaked token can make one phone buzz and one chat ring, its owner's, and
 * nothing else.
 *
 * Which channels carry it is the person's choice for the occasion `AGENT` in
 * the catalogue of ADR-052: every device that lists `AGENT`, and the linked
 * Telegram chat while `AGENT`/`TELEGRAM` is on.
 *
 * A token that may do nothing but this carries the scope `notify` and no
 * other (`API_TOKEN_SCOPES`). `write` and `admin` reach the route too, as
 * they reached `exo_push_send` before it moved here.
 */

/**
 * How often one credential, and one person in all, may send in a rolling
 * hour. Two limits because a person may hand out several tokens: each is held
 * on its own, and together they cannot make more noise than the person's own
 * limit. Generous for a script that speaks when something changes, tight
 * enough that a loop or a leaked token is a nuisance for an hour and no more.
 */
export const SELF_NOTICE_LIMITS = {
  perCredentialPerHour: 30,
  perPersonPerHour: 60,
} as const;

/** The longest text a message may carry. A push shows the start of it, Telegram all of it. */
export const SELF_NOTICE_BODY_MAX = 2000;

export const selfNoticeRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(SELF_NOTICE_BODY_MAX),
  /**
   * Where tapping it goes. Relative to the deployment or absolute within it;
   * an address anywhere else is refused, because a notification is one of the
   * few things a person taps without reading the target.
   */
  url: z.string().max(2000).optional(),
  /**
   * Replaces an earlier push carrying the same tag instead of stacking beside
   * it. Telegram has no such thing and shows every message.
   */
  tag: z.string().trim().max(120).optional(),
});
export type SelfNoticeRequest = z.infer<typeof selfNoticeRequestSchema>;

export const selfNoticeResponseSchema = z.object({
  /**
   * The message, for `GET /api/me/notify/:id`: whether it arrived anywhere,
   * which the counts below cannot say, because they are what was set off.
   */
  id: idSchema,
  /**
   * How many deliveries were set off per channel: devices for push, the
   * linked chat for Telegram. Zero everywhere is the interesting answer: it
   * means nobody listens, and a script should fall back to whatever else it
   * has.
   */
  channels: z.object({
    PUSH: z.number().int().nonnegative(),
    TELEGRAM: z.number().int().nonnegative(),
  }),
  /** The sum of `channels`. */
  total: z.number().int().nonnegative(),
  /** What this credential may still send in the current hour. */
  remainingThisHour: z.number().int().nonnegative(),
});
export type SelfNoticeResponse = z.infer<typeof selfNoticeResponseSchema>;

/**
 * Where one delivery of a message to oneself stands (issue #211), in the
 * words of `channel_delivery.status`: still on its way, out, given up, or
 * left out because its target went away (a device removed, a chat unlinked)
 * or it came too late to be news.
 */
export const SELF_NOTICE_DELIVERY_STATES = ['pending', 'sent', 'failed', 'dropped'] as const;
export const selfNoticeDeliveryStateSchema = z.enum(SELF_NOTICE_DELIVERY_STATES);
export type SelfNoticeDeliveryState = z.infer<typeof selfNoticeDeliveryStateSchema>;

/**
 * The message as a whole. `sent` as soon as one target has it, because a
 * person who heard it once has heard it; `pending` while nothing has
 * arrived and something may still; `failed` when nothing arrived and nothing
 * is still on its way, nobody listening included.
 */
export const SELF_NOTICE_STATES = ['pending', 'sent', 'failed'] as const;
export const selfNoticeStateSchema = z.enum(SELF_NOTICE_STATES);
export type SelfNoticeState = z.infer<typeof selfNoticeStateSchema>;

export const selfNoticeChannelSchema = z.enum(['PUSH', 'TELEGRAM']);
export type SelfNoticeChannel = z.infer<typeof selfNoticeChannelSchema>;

/**
 * A reason is a code (`push_gone`, `telegram_403`, `not_linked`, `stale`,
 * ...), never a sentence a push service or Telegram wrote, so nothing outside
 * this deployment speaks through the answer.
 */
export const selfNoticeErrorCodeSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

export const selfNoticeTargetSchema = z.object({
  channel: selfNoticeChannelSchema,
  /** The device (`exo_push_devices`) for push; null for the linked chat. */
  deviceId: idSchema.nullable(),
  status: selfNoticeDeliveryStateSchema,
  /**
   * Why it failed or was dropped, or why it is being tried again while
   * pending; null when nothing went wrong.
   */
  error: selfNoticeErrorCodeSchema.nullable(),
  updatedAt: isoDateTimeSchema,
});
export type SelfNoticeTarget = z.infer<typeof selfNoticeTargetSchema>;

/**
 * `GET /api/me/notify/:id`: how far one's own message got. Only its sender's
 * account may ask; for anybody else, and for a message older than a day, the
 * answer is `not_found`.
 */
export const selfNoticeStatusResponseSchema = z.object({
  id: idSchema,
  sentAt: isoDateTimeSchema,
  status: selfNoticeStateSchema,
  /** True once no target is pending any more: the answer will not change. */
  settled: z.boolean(),
  /**
   * Why a `failed` message reached nobody: `no_channel` when nobody listened
   * at all, otherwise the first target's reason. Null unless `failed`.
   */
  error: selfNoticeErrorCodeSchema.nullable(),
  counts: z.object({
    pending: z.number().int().nonnegative(),
    sent: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
  }),
  targets: z.array(selfNoticeTargetSchema),
});
export type SelfNoticeStatusResponse = z.infer<typeof selfNoticeStatusResponseSchema>;

/** Turns a stored reason into a code, or `error` when it is not one. */
export function selfNoticeErrorCode(reason: string | null): string | null {
  if (reason === null || reason === '') return null;
  return selfNoticeErrorCodeSchema.safeParse(reason).success ? reason : 'error';
}

/**
 * The message's state from its targets' states: the one rule the API answers
 * with, kept here so a client can read it rather than guess it.
 */
export function deriveSelfNoticeState(
  targets: readonly { status: SelfNoticeDeliveryState; error: string | null }[],
): Pick<SelfNoticeStatusResponse, 'status' | 'settled' | 'error' | 'counts'> {
  const counts = { pending: 0, sent: 0, failed: 0, dropped: 0 };
  for (const target of targets) counts[target.status] += 1;
  const settled = counts.pending === 0;
  if (counts.sent > 0) return { status: 'sent', settled, error: null, counts };
  if (!settled) return { status: 'pending', settled, error: null, counts };
  if (targets.length === 0) return { status: 'failed', settled, error: 'no_channel', counts };
  const reason = targets.find((target) => target.error !== null)?.error ?? 'undelivered';
  return { status: 'failed', settled, error: reason, counts };
}
