import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * External messaging channels (issue #211, ADR-134).
 *
 * A channel is a way into the ordinary chat from outside the browser: a
 * message that arrives there becomes a message in one of the person's own
 * conversations and starts an ordinary run, and the run's answer goes back the
 * way the question came. Telegram is the first adapter; the shapes here say
 * "channel" wherever the idea does not depend on it.
 */

/** The adapters this deployment knows. One today. */
export const CHANNEL_KINDS = ['telegram'] as const;
export const channelKindSchema = z.enum(CHANNEL_KINDS);
export type ChannelKind = z.infer<typeof channelKindSchema>;

/**
 * How long a pairing code is good for. Short, because it is typed into a
 * messenger by hand and nothing else ever needs it again.
 */
export const CHANNEL_PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/**
 * The alphabet of a pairing code: Crockford's base 32 without the letters a
 * person confuses with digits. Eight characters are 40 bits, and a code lives
 * ten minutes behind a per-sender limit on failed attempts.
 */
export const CHANNEL_PAIRING_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CHANNEL_PAIRING_CODE_LENGTH = 8;

/** How many codes one account may ask for in an hour. */
export const CHANNEL_PAIRING_CODES_PER_HOUR = 10;

/**
 * A code as a person might type it back: case and spaces or dashes between
 * groups do not matter, and the letters Crockford reads as digits are read
 * as those digits. Returns null for anything that cannot be a code.
 */
export function normalizeChannelPairingCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== CHANNEL_PAIRING_CODE_LENGTH) return null;
  for (const character of cleaned) {
    if (!CHANNEL_PAIRING_CODE_ALPHABET.includes(character)) return null;
  }
  return cleaned;
}

/** One person's link to Telegram, as the settings show it. No external id leaves the server. */
export const telegramChannelLinkSchema = z.object({
  linkedAt: isoDateTimeSchema,
  lastMessageAt: isoDateTimeSchema.nullable(),
  /** The workspace chosen for new conversations; null means the first in the person's list. */
  workspaceId: idSchema.nullable(),
  /** The workspace messages go to right now, resolved the way the next message will be. */
  effectiveWorkspaceId: idSchema.nullable(),
  effectiveWorkspaceName: z.string().nullable(),
  /** The conversation the next message continues, null when it starts a new one. */
  conversationId: idSchema.nullable(),
});
export type TelegramChannelLink = z.infer<typeof telegramChannelLinkSchema>;

export const telegramChannelStatusSchema = z.object({
  /** Whether this deployment has a bot configured at all. Without one nothing can be linked. */
  available: z.boolean(),
  /** The bot's user name without the `@`, when the deployment names it. */
  botUsername: z.string().nullable(),
  link: telegramChannelLinkSchema.nullable(),
  /** When the newest unused code expires, if one is waiting. The code itself is never shown again. */
  pendingCodeExpiresAt: isoDateTimeSchema.nullable(),
});
export type TelegramChannelStatus = z.infer<typeof telegramChannelStatusSchema>;

export const telegramPairingCodeResponseSchema = z.object({
  /** Shown once; only its hash is stored. */
  code: z.string(),
  expiresAt: isoDateTimeSchema,
  /** What to send the bot in a private chat. */
  startCommand: z.string(),
  /** `https://t.me/<bot>?start=<code>`, when the deployment names its bot. */
  deepLink: z.string().nullable(),
  botUsername: z.string().nullable(),
});
export type TelegramPairingCodeResponse = z.infer<typeof telegramPairingCodeResponseSchema>;

export const updateTelegramChannelRequestSchema = z.object({
  /** Where new conversations from Telegram start; null for the first workspace in one's list. */
  workspaceId: idSchema.nullable(),
});
export type UpdateTelegramChannelRequest = z.infer<typeof updateTelegramChannelRequestSchema>;

export const unlinkTelegramChannelResponseSchema = z.object({
  /** False when there was no link to remove. */
  unlinked: z.boolean(),
});
export type UnlinkTelegramChannelResponse = z.infer<typeof unlinkTelegramChannelResponseSchema>;

// ---------------------------------------------------------------------------
// What Telegram sends (Bot API `Update`), read leniently
// ---------------------------------------------------------------------------

/**
 * Telegram ids are 52-bit integers. They are kept as decimal strings
 * everywhere past the webhook, so no reader has to think about precision.
 */
const telegramIdSchema = z.union([z.number().int(), z.string().regex(/^-?\d{1,20}$/)]);

const telegramUserSchema = z.object({
  id: telegramIdSchema,
  is_bot: z.boolean().optional(),
});

const telegramChatSchema = z.object({
  id: telegramIdSchema,
  type: z.string().max(40),
});

/**
 * The parts of a `Message` this deployment reads. Everything else passes
 * through unread; the presence of a forward, a quote or a medium is all that
 * is asked about them, and never their content (ADR-030).
 */
export const telegramMessageSchema = z
  .object({
    message_id: z.number().int(),
    from: telegramUserSchema.optional(),
    chat: telegramChatSchema,
    date: z.number().int().optional(),
    text: z.string().max(10_000).optional(),
    caption: z.string().optional(),
    forward_origin: z.unknown().optional(),
    forward_from: z.unknown().optional(),
    forward_from_chat: z.unknown().optional(),
    forward_date: z.number().optional(),
    is_automatic_forward: z.boolean().optional(),
    via_bot: z.unknown().optional(),
  })
  .passthrough();
export type TelegramMessage = z.infer<typeof telegramMessageSchema>;

export const telegramUpdateSchema = z
  .object({
    update_id: z.number().int().nonnegative(),
    message: telegramMessageSchema.optional(),
  })
  .passthrough();
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

/** The largest webhook body the API reads. A text message is far below it. */
export const TELEGRAM_WEBHOOK_MAX_BYTES = 64 * 1024;

/** How many messages one chat may send in a minute before the rest are dropped unread. */
export const CHANNEL_INBOUND_PER_MINUTE = 20;
