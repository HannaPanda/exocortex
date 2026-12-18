import { splitTelegramHtml, telegramHtmlToPlainText } from './telegram-html';

/**
 * Text helpers of the messaging channels (issue #211, ADR-134): cutting a
 * long answer into messages a messenger accepts, and reading a command.
 */

/**
 * Telegram takes 4096 characters per message, counted after entities are
 * parsed. Plain text has none, and this stays below the limit in UTF-16 code
 * units, which is never more than Telegram counts.
 */
export const TELEGRAM_PART_MAX = 4000;

/** How many messages one answer may become; the rest is a pointer to the browser. */
export const TELEGRAM_MAX_PARTS = 8;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Splits `text` into parts of at most `max` UTF-16 code units, preferring a
 * blank line, then a line break, then a space as the place to cut, and never
 * cutting a surrogate pair in half. Parts are trimmed; empty ones dropped.
 */
export function splitMessage(text: string, max: number = TELEGRAM_PART_MAX): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = -1;
    for (const separator of ['\n\n', '\n', ' ']) {
      const at = window.lastIndexOf(separator);
      // A cut in the first fifth would leave a sliver; take the hard cut instead.
      if (at > max / 5) {
        cut = at;
        break;
      }
    }
    if (cut === -1) {
      cut = max;
      if (isHighSurrogate(rest.charCodeAt(cut - 1))) cut -= 1;
    }
    const part = rest.slice(0, cut).trim();
    if (part.length > 0) parts.push(part);
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}

/**
 * The parts of an answer as they are sent: at most `TELEGRAM_MAX_PARTS`,
 * the last one ending in `overflowNote` when the answer was longer, and a
 * `(1/3)` counter on each when there is more than one.
 */
export function partsForDelivery(text: string, overflowNote: string): string[] {
  const reserve = 16;
  const parts = splitMessage(text, TELEGRAM_PART_MAX - reserve - overflowNote.length - 2);
  let shown = parts;
  if (parts.length > TELEGRAM_MAX_PARTS) {
    shown = parts.slice(0, TELEGRAM_MAX_PARTS);
    shown[shown.length - 1] = `${shown[shown.length - 1]}\n\n${overflowNote}`;
  }
  if (shown.length === 1) return shown;
  return shown.map((part, index) => `(${index + 1}/${shown.length})\n${part}`);
}

/**
 * The same for an answer in Telegram HTML (ADR-135): each part closes the
 * tags it opened and the next opens them again (`splitTelegramHtml`), the
 * counter and the overflow note are text, and `overflowNote` is HTML already.
 */
export function htmlPartsForDelivery(html: string, overflowNote: string): string[] {
  const reserve = 16;
  const parts = splitTelegramHtml(
    html,
    TELEGRAM_PART_MAX - reserve - telegramHtmlToPlainText(overflowNote).length - 2,
  );
  let shown = parts;
  if (parts.length > TELEGRAM_MAX_PARTS) {
    shown = parts.slice(0, TELEGRAM_MAX_PARTS);
    shown[shown.length - 1] = `${shown[shown.length - 1]}\n\n${overflowNote}`;
  }
  if (shown.length === 1) return shown;
  return shown.map((part, index) => `(${index + 1}/${shown.length})\n${part}`);
}

export type ChannelCommand =
  | { name: 'start'; argument: string | null }
  | { name: 'help' | 'status' | 'cancel' | 'new' }
  | { name: 'unknown' };

/**
 * Reads a command the way Telegram writes it: `/name`, optionally
 * `/name@botname`, then an argument. Text that is not a command at all
 * answers null.
 */
export function parseChannelCommand(text: string): ChannelCommand | null {
  const match = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{3,64})?(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  if (match === null) return text.trim().startsWith('/') ? { name: 'unknown' } : null;
  const name = (match[1] ?? '').toLowerCase();
  const argument = match[2]?.trim() ?? '';
  switch (name) {
    case 'start':
      return { name: 'start', argument: argument.length > 0 ? argument : null };
    case 'help':
    case 'hilfe':
      return { name: 'help' };
    case 'status':
      return { name: 'status' };
    case 'cancel':
    case 'abbrechen':
      return { name: 'cancel' };
    case 'new':
    case 'neu':
      return { name: 'new' };
    default:
      return { name: 'unknown' };
  }
}
