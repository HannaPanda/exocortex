/**
 * The one place that speaks to the Telegram Bot API (issue #211, ADR-134).
 *
 * The Bot API carries the token in the request path, so this module never
 * lets a URL out: not into an error, not into a log line, not into a return
 * value. A failure is reported as a kind and a status code, nothing else.
 */

const API_BASE = 'https://api.telegram.org';
const TIMEOUT_MS = 15_000;

export type TelegramSendResult =
  | { ok: true }
  /** Worth another try: Telegram asked to wait, answered 5xx, or did not answer. */
  | { ok: false; retry: true; retryAfterMs: number | null; reason: string }
  /** Not worth another try: the chat is gone, the bot was blocked, the request was refused. */
  | { ok: false; retry: false; reason: string };

export interface TelegramClient {
  sendMessage(input: { chatId: string; text: string }): Promise<TelegramSendResult>;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface BotApiAnswer {
  ok?: boolean;
  error_code?: number;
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
  return { ok: false, retry: false, reason: `telegram_${code}` };
}

export function createTelegramClient(options: {
  token: string;
  fetch?: FetchLike;
}): TelegramClient {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  return {
    async sendMessage({ chatId, text }) {
      let response: Response;
      try {
        response = await doFetch(`${API_BASE}/bot${options.token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // Plain text, no `parse_mode`: nothing in the answer can be read as
          // markup, so there is nothing to escape and nothing to inject.
          body: JSON.stringify({
            chat_id: chatId,
            text,
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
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
    },
  };
}
