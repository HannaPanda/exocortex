import { createHash, timingSafeEqual } from 'node:crypto';

import { type TelegramMessage, telegramUpdateSchema } from '@exocortex/contracts';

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

/** What a received message is, as far as this slice reads it. */
export type ReceivedKind = 'text' | 'command' | 'forward' | 'media';

export interface ReceivedMessage {
  updateId: number;
  externalChatId: string;
  externalUserId: string;
  externalMessageId: string;
  chatType: string;
  kind: ReceivedKind;
  /** The sender's own words; null for a forward or a medium, whose content is never read. */
  text: string | null;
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

/**
 * Reads one update. Returns null for anything that is not a message from a
 * person (an edit, a channel post, a bot, an update this slice does not ask
 * for), which the webhook acknowledges and drops.
 *
 * A forwarded message is foreign text by definition (ADR-030): it is marked
 * as such and its words are not kept at all. A quote or a reply only adds
 * fields this reader ignores, so only the sender's own `text` is taken.
 */
export function readTelegramUpdate(body: unknown): ReceivedMessage | null {
  const parsed = telegramUpdateSchema.safeParse(body);
  if (!parsed.success) return null;
  const message = parsed.data.message;
  if (message === undefined || message.from === undefined) return null;
  if (message.from.is_bot === true) return null;

  const base = {
    updateId: parsed.data.update_id,
    externalChatId: String(message.chat.id),
    externalUserId: String(message.from.id),
    externalMessageId: String(message.message_id),
    chatType: message.chat.type,
  };
  if (isForward(message)) return { ...base, kind: 'forward', text: null };
  const text = message.text?.trim() ?? '';
  if (message.text === undefined || text.length === 0)
    return { ...base, kind: 'media', text: null };
  return { ...base, kind: text.startsWith('/') ? 'command' : 'text', text };
}
