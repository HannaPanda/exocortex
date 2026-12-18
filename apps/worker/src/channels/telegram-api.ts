/**
 * The one place that speaks to the Telegram Bot API (issue #211, ADR-134).
 *
 * The Bot API carries the token in the request path, so this module never
 * lets a URL out: not into an error, not into a log line, not into a return
 * value. A failure is reported as a kind and a status code, nothing else.
 */

/** Telegram's own Bot API, unless the environment names another (`TELEGRAM_API_BASE_URL`). */
export const TELEGRAM_API_BASE = 'https://api.telegram.org';
const TIMEOUT_MS = 15_000;

export type TelegramSendResult =
  | { ok: true }
  /** Worth another try: Telegram asked to wait, answered 5xx, or did not answer. */
  | { ok: false; retry: true; retryAfterMs: number | null; reason: string }
  /** Not worth another try: the chat is gone, the bot was blocked, the request was refused. */
  | { ok: false; retry: false; reason: string };

export interface TelegramClient {
  /**
   * `html` sends the text with `parse_mode: HTML` (ADR-135); the caller has
   * built it from `telegram-html.ts`, which escapes everything it did not
   * write as markup. Without it the text is plain and nothing is read as
   * markup at all.
   */
  sendMessage(input: { chatId: string; text: string; html?: boolean }): Promise<TelegramSendResult>;
  /** Shows "typing..." in the chat for about five seconds, or until the next message. */
  sendChatAction(input: { chatId: string; action: 'typing' }): Promise<TelegramSendResult>;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface BotApiAnswer {
  ok?: boolean;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

function readAnswer(value: unknown): BotApiAnswer {
  if (value === null || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const parameters =
    record['parameters'] !== null && typeof record['parameters'] === 'object'
      ? (record['parameters'] as Record<string, unknown>)
      : {};
  return {
    ok: typeof record['ok'] === 'boolean' ? record['ok'] : undefined,
    error_code: typeof record['error_code'] === 'number' ? record['error_code'] : undefined,
    description: typeof record['description'] === 'string' ? record['description'] : undefined,
    parameters: {
      retry_after:
        typeof parameters['retry_after'] === 'number' ? parameters['retry_after'] : undefined,
    },
  };
}

/** How one answer of the Bot API is read, apart from the request, so it can be tested alone. */
export function classifyTelegramAnswer(status: number, body: unknown): TelegramSendResult {
  const answer = readAnswer(body);
  if (status >= 200 && status < 300 && answer.ok === true) return { ok: true };
  const code = answer.error_code ?? status;
  if (code === 429) {
    const seconds = answer.parameters?.retry_after;
    return {
      ok: false,
      retry: true,
      retryAfterMs: seconds === undefined ? null : Math.max(1, seconds) * 1000,
      reason: 'telegram_429',
    };
  }
  if (code >= 500)
    return { ok: false, retry: true, retryAfterMs: null, reason: `telegram_${code}` };
  // Telegram could not read the markup. Its own words are not kept (they may
  // quote the message); the kind is enough to resend the part as plain text.
  if (code === 400 && PARSE_REFUSAL.test(answer.description ?? '')) {
    return { ok: false, retry: false, reason: 'telegram_parse' };
  }
  return { ok: false, retry: false, reason: `telegram_${code}` };
}

/** How the Bot API says it could not read a message's entities. */
const PARSE_REFUSAL =
  /can't parse entities|can't find end|unsupported start tag|unexpected end tag|unclosed start tag/i;

/** A chat action is a hint, not a message: it may not hold up the queue it runs on. */
const CHAT_ACTION_TIMEOUT_MS = 3_000;

export function createTelegramClient(options: {
  token: string;
  /** The validated `TELEGRAM_API_BASE_URL`, without a trailing slash; Telegram's own by default. */
  baseUrl?: string;
  fetch?: FetchLike;
}): TelegramClient {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const baseUrl = (options.baseUrl ?? TELEGRAM_API_BASE).replace(/\/+$/, '');

  async function call(
    method: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<TelegramSendResult> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}/bot${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // The error of a failed fetch may quote the address, and the address
      // holds the token: it is dropped, not logged.
      return { ok: false, retry: true, retryAfterMs: null, reason: 'network' };
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return classifyTelegramAnswer(response.status, body);
  }

  return {
    async sendMessage({ chatId, text, html }) {
      return call(
        'sendMessage',
        {
          chat_id: chatId,
          text,
          // Without `html`, plain text: nothing in it can be read as markup.
          ...(html === true ? { parse_mode: 'HTML' } : {}),
          link_preview_options: { is_disabled: true },
        },
        TIMEOUT_MS,
      );
    },
    async sendChatAction({ chatId, action }) {
      return call('sendChatAction', { chat_id: chatId, action }, CHAT_ACTION_TIMEOUT_MS);
    },
  };
}
