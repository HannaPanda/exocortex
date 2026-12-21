import { z } from 'zod';

import { isApprovalAttention } from './attention';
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

/**
 * After how long a pause the next message from a linked chat starts a new
 * conversation by itself (issue #426), in minutes. Two hours unless the person
 * chooses otherwise; `0` never starts one, and `/new` still does it at once.
 * At most a week: past that a pause is not a pause any more.
 */
export const CHANNEL_NEW_CONVERSATION_AFTER_DEFAULT_MINUTES = 120;
export const CHANNEL_NEW_CONVERSATION_AFTER_MAX_MINUTES = 7 * 24 * 60;
export const channelNewConversationAfterMinutesSchema = z
  .number()
  .int()
  .min(0)
  .max(CHANNEL_NEW_CONVERSATION_AFTER_MAX_MINUTES);

/**
 * Whether a message received at `receivedAt` comes after the link's pause
 * (issue #426): the conversation it would continue last saw a message at
 * `lastMessageAt`, and at least `afterMinutes` have passed since. Reaching the
 * limit exactly counts as past it; `0` never does.
 */
export function isPastChannelPause(input: {
  afterMinutes: number;
  lastMessageAt: Date;
  receivedAt: Date;
}): boolean {
  if (input.afterMinutes <= 0) return false;
  return input.receivedAt.getTime() - input.lastMessageAt.getTime() >= input.afterMinutes * 60_000;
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
  /**
   * Whether a notice about an approval carries buttons to answer it in the
   * chat (ADR-137). Off until the person switches it on at the browser.
   */
  approvalButtons: z.boolean(),
  /**
   * After how many minutes without a message the next one starts a new
   * conversation by itself (issue #426); `0` never.
   */
  newConversationAfterMinutes: channelNewConversationAfterMinutesSchema,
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

/**
 * Changes one's own link. Each field is optional and only a field that is
 * named changes; a request naming none is refused.
 */
export const updateTelegramChannelRequestSchema = z
  .object({
    /** Where new conversations from Telegram start; null for the first workspace in one's list. */
    workspaceId: idSchema.nullable().optional(),
    /** The pause after which the next message starts a new conversation (issue #426); 0 never. */
    newConversationAfterMinutes: channelNewConversationAfterMinutesSchema.optional(),
  })
  .refine(
    (request) =>
      request.workspaceId !== undefined || request.newConversationAfterMinutes !== undefined,
    { message: 'Name at least one of workspaceId and newConversationAfterMinutes' },
  );
export type UpdateTelegramChannelRequest = z.infer<typeof updateTelegramChannelRequestSchema>;

/**
 * Switching the approval buttons on or off (ADR-137). Only a person signed in
 * at the browser does it: every token, a run's and an agent's alike, is
 * refused with `channel_approval_buttons_browser_only`.
 */
export const setTelegramApprovalButtonsRequestSchema = z.object({
  enabled: z.boolean(),
});
export type SetTelegramApprovalButtonsRequest = z.infer<
  typeof setTelegramApprovalButtonsRequestSchema
>;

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
    /** A photo's or a document's words; Telegram allows 1024 characters. */
    caption: z.string().max(10_000).optional(),
    /** One update per photo of an album; they share this id (phase C). */
    media_group_id: z.string().max(100).optional(),
    forward_origin: z.unknown().optional(),
    forward_from: z.unknown().optional(),
    forward_from_chat: z.unknown().optional(),
    forward_date: z.number().optional(),
    is_automatic_forward: z.boolean().optional(),
    via_bot: z.unknown().optional(),
  })
  .passthrough();
export type TelegramMessage = z.infer<typeof telegramMessageSchema>;

/**
 * A press on a button under one of the bot's messages (ADR-137). `data` is
 * what the bot put on the button, at most 64 bytes; `message` is the bot's
 * message the button is under, absent for a message sent in inline mode,
 * which this bot never sends.
 */
export const telegramCallbackQuerySchema = z
  .object({
    id: z.string().min(1).max(128),
    from: telegramUserSchema,
    message: z
      .object({ message_id: z.number().int(), chat: telegramChatSchema })
      .passthrough()
      .optional(),
    data: z.string().max(256).optional(),
  })
  .passthrough();
export type TelegramCallbackQuery = z.infer<typeof telegramCallbackQuerySchema>;

export const telegramUpdateSchema = z
  .object({
    update_id: z.number().int().nonnegative(),
    message: telegramMessageSchema.optional(),
    callback_query: telegramCallbackQuerySchema.optional(),
  })
  .passthrough();
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

/** The largest webhook body the API reads. A text message is far below it. */
export const TELEGRAM_WEBHOOK_MAX_BYTES = 64 * 1024;

// ---------------------------------------------------------------------------
// Photos and documents (issue #211, phase C, ADR-134 addendum)
// ---------------------------------------------------------------------------

/**
 * The largest file the Bot API hands a bot (`getFile`). Above it Telegram
 * refuses the download, so the bot refuses the file at once and points at the
 * browser, which takes larger ones.
 */
export const TELEGRAM_FILE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * How long the photos of one album (`media_group_id`) are gathered after the
 * newest of them arrived. Telegram posts an album as one update per photo,
 * usually within a second; they become one message and one run.
 */
export const CHANNEL_ALBUM_GATHER_MS = 1_500;

/** A Telegram `file_id`: opaque, base64url-like, and never a path. */
const TELEGRAM_FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;

/**
 * A file the person sent, as the webhook stores it: Telegram's handle to
 * fetch it with, the size Telegram claims, and the name the person gave a
 * document. What it is, is read from its bytes once it is fetched, never
 * from what Telegram says.
 */
export interface ChannelFileReference {
  fileId: string;
  /** Telegram's figure, or null when it named none. Checked again while streaming. */
  fileSize: number | null;
  /** A document's own name; null for a photo. */
  fileName: string | null;
  /**
   * How long a voice message lasts, as Telegram declared it (ADR-136); absent
   * for a photo or a document. Checked against the limit before the file is
   * fetched, and again against the container once it is.
   */
  durationSeconds?: number | null;
}

const photoSizeSchema = z
  .object({
    file_id: z.string().regex(TELEGRAM_FILE_ID),
    width: z.number().int().nonnegative().optional(),
    height: z.number().int().nonnegative().optional(),
    file_size: z.number().int().nonnegative().optional(),
  })
  .passthrough();

const documentSchema = z
  .object({
    file_id: z.string().regex(TELEGRAM_FILE_ID),
    file_name: z.string().optional(),
    file_size: z.number().int().nonnegative().optional(),
  })
  .passthrough();

/**
 * The largest rendition of a photo Telegram offers that the Bot API will
 * still hand over: Telegram sends each photo in several sizes, smallest first.
 * Null when none is readable or every one is over the limit, which the caller
 * reads as "too large" when sizes were named.
 */
export function pickTelegramPhoto(value: unknown): ChannelFileReference | null {
  const parsed = z.array(photoSizeSchema).max(20).safeParse(value);
  if (!parsed.success || parsed.data.length === 0) return null;
  const candidates = parsed.data.filter(
    (size) => size.file_size === undefined || size.file_size <= TELEGRAM_FILE_MAX_BYTES,
  );
  const area = (size: (typeof candidates)[number]): number =>
    (size.width ?? 0) * (size.height ?? 0) || (size.file_size ?? 0);
  const best = candidates.reduce<(typeof candidates)[number] | null>(
    (chosen, size) => (chosen === null || area(size) >= area(chosen) ? size : chosen),
    null,
  );
  if (best === null) {
    // Every rendition is over the limit: the largest is named, so the
    // refusal can say how large.
    const largest = parsed.data.at(-1)!;
    return { fileId: largest.file_id, fileSize: largest.file_size ?? null, fileName: null };
  }
  return { fileId: best.file_id, fileSize: best.file_size ?? null, fileName: null };
}

/** A document's handle and name, or null when it cannot be read. */
export function readTelegramDocument(value: unknown): ChannelFileReference | null {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) return null;
  // Only the last path segment, bounded: a name is a hint for a text file's
  // type and the file's label, nothing else.
  const name = parsed.data.file_name?.split(/[/\\]/).pop()?.trim().slice(0, 200) ?? '';
  return {
    fileId: parsed.data.file_id,
    fileSize: parsed.data.file_size ?? null,
    fileName: name.length > 0 ? name : null,
  };
}

const voiceSchema = z
  .object({
    file_id: z.string().regex(TELEGRAM_FILE_ID),
    file_size: z.number().int().nonnegative().optional(),
    duration: z.number().int().nonnegative().optional(),
  })
  .passthrough();

/**
 * A voice note, an audio file or a round video (whose sound is what is
 * heard), as a handle to fetch it with and its declared length (issue
 * #211, ADR-136). Null when it cannot be read.
 */
export function readTelegramVoice(value: unknown): ChannelFileReference | null {
  const parsed = voiceSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    fileId: parsed.data.file_id,
    fileSize: parsed.data.file_size ?? null,
    fileName: null,
    durationSeconds: parsed.data.duration ?? null,
  };
}

/** How many messages one chat may send in a minute before the rest are dropped unread. */
export const CHANNEL_INBOUND_PER_MINUTE = 20;

// ---------------------------------------------------------------------------
// Approving by button (issue #211, phase C, ADR-137)
// ---------------------------------------------------------------------------

/**
 * How long a button under a notice answers. A day: long enough for a notice
 * that arrived in the night, short enough that an old chat history holds no
 * live buttons. After that the link in the notice still leads to the browser.
 */
export const CHANNEL_APPROVAL_BUTTON_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * What a button carries: a version prefix and 32 random bytes in base64url,
 * 45 characters of the 64 bytes Telegram allows. No id, no option and no
 * right is in it; the server finds all of that by the value's hash.
 */
export const CHANNEL_APPROVAL_CALLBACK_PREFIX = 'a1:';
const APPROVAL_CALLBACK = /^a1:[A-Za-z0-9_-]{43}$/;

/** Whether `data` has the shape of an approval button's value. Says nothing about whether it is valid. */
export function isChannelApprovalCallbackData(data: string): boolean {
  return APPROVAL_CALLBACK.test(data);
}

/**
 * The options of an item that a notice offers as buttons (ADR-137), or none.
 *
 * Only an approval (`isApprovalAttention`) that is still open, offers one to
 * six options and can be answered without words: a button cannot carry a
 * note, so an item that needs one keeps its link. An approval of a changeset
 * never gets buttons (ADR-119): deciding it is deciding the proposal, which
 * takes its preview, and that is the browser's.
 */
export function channelApprovalButtonOptions(item: {
  status: string;
  kind: string;
  action: string | null;
  /** What the item is bound to: pages, a changeset, a refused call (issue #427), or nothing. */
  subjectKind: 'pages' | 'changeset' | 'call' | null;
  workflow: boolean;
  options: readonly { id: string; label: string | null }[];
  noteMode: string;
}): { id: string; label: string | null }[] {
  if (item.status.toLowerCase() !== 'open') return [];
  if (item.subjectKind === 'changeset') return [];
  const approval = isApprovalAttention({
    kind: item.kind,
    action: item.action,
    bound: item.subjectKind !== null,
    workflow: item.workflow,
  });
  if (!approval) return [];
  if (item.noteMode.toLowerCase() === 'required') return [];
  if (item.options.length === 0 || item.options.length > 6) return [];
  return item.options.map((option) => ({ id: option.id, label: option.label }));
}

/**
 * What became of a press, as the API answers the worker (ADR-137). `invalid`
 * is every refusal alike (unknown, used, expired, another sender, a link that
 * is gone or switched off, a locked account, an item that is settled or not
 * the person's to answer): the chat is told "no longer valid" and nothing
 * else. `stale` is an approval bound to pages that moved since it was asked
 * (ADR-068): it is settled as obsolete and approves nothing.
 */
export const channelApprovalAnswerResponseSchema = z.object({
  outcome: z.enum(['answered', 'stale', 'invalid']),
  attentionItemId: idSchema.nullable(),
  optionId: z.string().nullable(),
});
export type ChannelApprovalAnswerResponse = z.infer<typeof channelApprovalAnswerResponseSchema>;
