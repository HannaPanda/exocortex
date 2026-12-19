import { createHash, timingSafeEqual } from 'node:crypto';

import {
  type ChannelFileReference,
  isChannelApprovalCallbackData,
  pickTelegramPhoto,
  readTelegramDocument,
  readTelegramVoice,
  type TelegramCallbackQuery,
  type TelegramMessage,
  telegramUpdateSchema,
} from '@exocortex/contracts';
import { hashChannelApprovalToken } from '@exocortex/database';

/**
 * The pure half of the Telegram webhook (issue #211, ADR-134): whether a call
 * carries the deployment's secret, and what a received update is.
 */

/**
 * Compares the secret Telegram sent with the configured one in constant
 * time. Both sides are hashed first, so the comparison does not depend on
 * their lengths either, and a missing header is simply a mismatch.
 */
export function webhookSecretMatches(expected: string, provided: unknown): boolean {
  if (typeof provided !== 'string' || provided.length === 0 || provided.length > 256) return false;
  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(provided).digest();
  return timingSafeEqual(left, right);
}

/**
 * What a received message is, as far as the channel reads it. `photo` and
 * `document` are files the person sent (phase C); `voice` is a voice note,
 * an audio file or a round video, whose speech becomes the message's text
 * once the person consented (ADR-136); `media` is
 * everything else that carries no words of the person's (a video, a sticker,
 * a location), refused.
 */
export type ReceivedKind =
  'text' | 'command' | 'forward' | 'photo' | 'document' | 'voice' | 'media' | 'callback';

export interface ReceivedMessage {
  updateId: number;
  externalChatId: string;
  externalUserId: string;
  externalMessageId: string;
  chatType: string;
  kind: ReceivedKind;
  /**
   * The sender's own words: the text, or a photo's or document's caption.
   * Null for a forward or a refused medium, whose content is never read.
   */
  text: string | null;
  /** The file of a photo, a document or a voice message, to be fetched by the worker. */
  file: ChannelFileReference | null;
  /** The album a photo belongs to, so its photos become one message. */
  mediaGroupId: string | null;
  /** A pressed button (ADR-137): Telegram's id for the press, to answer it once. */
  callbackQueryId: string | null;
  /**
   * The SHA-256 of the button's value, when it has the shape of an approval
   * button's; null for anything else. The value itself is never stored.
   */
  callbackDataHash: string | null;
}

/** Fields that make a message a voice message: what is heard becomes its text (ADR-136). */
const VOICE_FIELDS = ['voice', 'audio', 'video_note'] as const;
/**
 * Fields of media the channel does not take. `animation` comes first in
 * `read` below on purpose: Telegram sends a GIF with both `animation` and
 * `document`, and it is a video, not a document.
 */
const REFUSED_MEDIA_FIELDS = [
  'animation',
  'video',
  'sticker',
  'paid_media',
  'story',
  'location',
  'venue',
  'contact',
  'poll',
  'dice',
  'game',
] as const;

function has(message: TelegramMessage, field: string): boolean {
  return (message as Record<string, unknown>)[field] !== undefined;
}

function isForward(message: TelegramMessage): boolean {
  return (
    message.forward_origin !== undefined ||
    message.forward_from !== undefined ||
    message.forward_from_chat !== undefined ||
    message.forward_date !== undefined ||
    message.is_automatic_forward === true ||
    message.via_bot !== undefined
  );
}

type Content = Pick<ReceivedMessage, 'kind' | 'text' | 'file' | 'mediaGroupId'>;

const NONE = { text: null, file: null, mediaGroupId: null } as const;
const NO_CALLBACK = { callbackQueryId: null, callbackDataHash: null } as const;

/**
 * What a message carries other than plain text: a forward, a voice note, a
 * refused medium, or a photo or document with its caption. Null for a
 * message that is plain text, or nothing.
 */
function readContent(message: TelegramMessage): Content | null {
  // A forwarded photo or file is somebody else's as much as forwarded text.
  if (isForward(message)) return { ...NONE, kind: 'forward' };
  const voiceField = VOICE_FIELDS.find((field) => has(message, field));
  if (voiceField !== undefined) {
    const caption = message.caption?.trim() ?? '';
    return {
      kind: 'voice',
      // A caption is the person's own words beside what they said.
      text: caption.length > 0 ? caption : null,
      file: readTelegramVoice((message as Record<string, unknown>)[voiceField]),
      mediaGroupId: null,
    };
  }
  if (REFUSED_MEDIA_FIELDS.some((field) => has(message, field))) {
    return { ...NONE, kind: 'media' };
  }
  const raw = message as Record<string, unknown>;
  const photo = raw['photo'] !== undefined;
  if (!photo && raw['document'] === undefined) return null;
  const file = photo ? pickTelegramPhoto(raw['photo']) : readTelegramDocument(raw['document']);
  if (file === null) return { ...NONE, kind: 'media' };
  const caption = message.caption?.trim() ?? '';
  return {
    kind: photo ? 'photo' : 'document',
    // A caption is the message's text; it is never read as a command.
    text: caption.length > 0 ? caption : null,
    file,
    mediaGroupId: message.media_group_id ?? null,
  };
}

/**
 * Reads one update. Returns null for anything that is not a message from a
 * person (an edit, a channel post, a bot, an update this slice does not ask
 * for), which the webhook acknowledges and drops.
 *
 * A forwarded message is foreign text by definition (ADR-030): it is marked
 * as such and its words are not kept at all, and that holds for a forwarded
 * photo or file too. A quote or a reply only adds fields this reader ignores,
 * so only the sender's own `text` or `caption` is taken. A photo or a
 * document is kept as Telegram's handle to fetch it with; its bytes are the
 * worker's to fetch and judge.
 */
export function readTelegramUpdate(body: unknown): ReceivedMessage | null {
  const parsed = telegramUpdateSchema.safeParse(body);
  if (!parsed.success) return null;
  if (parsed.data.callback_query !== undefined) {
    return readCallback(parsed.data.update_id, parsed.data.callback_query);
  }
  const message = parsed.data.message;
  if (message === undefined || message.from === undefined) return null;
  if (message.from.is_bot === true) return null;

  const base = {
    updateId: parsed.data.update_id,
    externalChatId: String(message.chat.id),
    externalUserId: String(message.from.id),
    externalMessageId: String(message.message_id),
    chatType: message.chat.type,
    ...NO_CALLBACK,
  };
  const content = readContent(message);
  if (content !== null) return { ...base, ...content };
  const text = message.text?.trim() ?? '';
  if (message.text === undefined || text.length === 0) return { ...base, ...NONE, kind: 'media' };
  return { ...base, ...NONE, kind: text.startsWith('/') ? 'command' : 'text', text };
}

/**
 * A pressed button (ADR-137). Kept as the sender, the chat and the message
 * the button is under, Telegram's id for the press and the hash of the
 * button's value; the value is a one-time secret and is not kept. A press
 * under a message the bot did not send into a chat (inline mode) has no
 * message and is dropped, as is one from a bot.
 */
function readCallback(updateId: number, query: TelegramCallbackQuery): ReceivedMessage | null {
  if (query.from.is_bot === true || query.message === undefined) return null;
  const data = query.data ?? '';
  return {
    updateId,
    externalChatId: String(query.message.chat.id),
    externalUserId: String(query.from.id),
    externalMessageId: String(query.message.message_id),
    chatType: query.message.chat.type,
    kind: 'callback',
    ...NONE,
    callbackQueryId: query.id,
    callbackDataHash: isChannelApprovalCallbackData(data) ? hashChannelApprovalToken(data) : null,
  };
}
