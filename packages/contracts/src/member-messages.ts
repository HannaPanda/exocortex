import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * A short message from one person to another, delivered as a push
 * notification (issue #394, ADR-117).
 *
 * `exo_push_send` reaches only one's own devices (ADR-048); this is the one
 * way to reach somebody else's, and everything about it is bounded because of
 * that: who may be addressed (somebody one works with), how long it is, how
 * often it may happen, and what a link in it may open.
 */

/** How long the two parts of a message may be. A lock screen shows about this much. */
export const MEMBER_MESSAGE_TITLE_MAX = 80;
export const MEMBER_MESSAGE_BODY_MAX = 300;

/**
 * How many messages may be sent within one rolling hour.
 *
 * Per pair: ten is a conversation's worth of nudges, and more than that from
 * one person to one person is a habit a chat tool serves better. Per sender:
 * thirty lets somebody tell a whole small team about one thing without
 * letting one account (or one runaway agent) page a deployment. Per
 * recipient: thirty, so several senders together cannot turn one phone into
 * a pager either.
 */
export const MEMBER_MESSAGE_LIMITS = {
  perPairPerHour: 10,
  perSenderPerHour: 30,
  perRecipientPerHour: 30,
} as const;

/** How a person is somebody one may write to. */
export const memberMessageConnections = ['workspace', 'share'] as const;
export const memberMessageConnectionSchema = z.enum(memberMessageConnections);
export type MemberMessageConnection = z.infer<typeof memberMessageConnectionSchema>;

export const memberMessageRecipientSchema = z.object({
  userId: idSchema,
  name: z.string(),
  /** Whether a workspace is shared, or only a page share links the two. */
  connection: memberMessageConnectionSchema,
});
export type MemberMessageRecipient = z.infer<typeof memberMessageRecipientSchema>;

export const memberMessageRecipientsResponseSchema = z.object({
  recipients: z.array(memberMessageRecipientSchema),
});
export type MemberMessageRecipientsResponse = z.infer<typeof memberMessageRecipientsResponseSchema>;

export const sendMemberMessageRequestSchema = z.object({
  /** The person to write to, from `GET /api/me/messages/recipients`. */
  recipientId: idSchema,
  title: z.string().trim().min(1).max(MEMBER_MESSAGE_TITLE_MAX),
  body: z.string().trim().min(1).max(MEMBER_MESSAGE_BODY_MAX),
  /**
   * A page of this installation to open when the message is tapped. Kept only
   * when the recipient may see the page themselves; otherwise it is dropped
   * and the answer says so.
   */
  documentId: idSchema.optional(),
});
export type SendMemberMessageRequest = z.infer<typeof sendMemberMessageRequestSchema>;

export const sendMemberMessageResponseSchema = z.object({
  /**
   * Whether a notification was queued at all. False means none of the
   * recipient's devices accepts messages from members (or they have none),
   * which the sender should hear instead of a quiet success.
   */
  queued: z.boolean(),
  /** Whether the page link travelled with it. False when none was asked for. */
  linkIncluded: z.boolean(),
  /** How many messages this sender may still send to this person within the hour. */
  remainingForRecipient: z.number().int().nonnegative(),
});
export type SendMemberMessageResponse = z.infer<typeof sendMemberMessageResponseSchema>;
