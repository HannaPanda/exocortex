import { z } from 'zod';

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
