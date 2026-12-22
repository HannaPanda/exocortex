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
const FILE_METHODS = { photo: 'sendPhoto', document: 'sendDocument', voice: 'sendVoice' } as const;
/** Sending a picture uploads it; that takes longer than a sentence. */
const FILE_TIMEOUT_MS = 60_000;

export type TelegramSendResult =
  | { ok: true }
  /** Worth another try: Telegram asked to wait, answered 5xx, or did not answer. */
  | { ok: false; retry: true; retryAfterMs: number | null; reason: string }
  /** Not worth another try: the chat is gone, the bot was blocked, the request was refused. */
  | { ok: false; retry: false; reason: string };

/**
 * Buttons under a message (ADR-137): rows of a label and the value Telegram
 * hands back when one is pressed, at most 64 bytes.
 */
export type TelegramInlineKeyboard = readonly (readonly {
  text: string;
  callbackData: string;
}[])[];

export interface TelegramClient {
  /**
   * `html` sends the text with `parse_mode: HTML` (ADR-135); the caller has
   * built it from `telegram-html.ts`, which escapes everything it did not
   * write as markup. Without it the text is plain and nothing is read as
   * markup at all. `keyboard` puts buttons under it (ADR-137).
   */
  sendMessage(input: {
    chatId: string;
    text: string;
    html?: boolean;
    keyboard?: TelegramInlineKeyboard;
  }): Promise<TelegramSendResult>;
  /**
   * Answers a pressed button (ADR-137), once: Telegram stops the spinner on
   * it and shows `text` as a short notice. Without an answer the button
   * spins for a while and nothing else happens.
   */
  answerCallbackQuery(input: {
    callbackQueryId: string;
    text: string;
  }): Promise<TelegramSendResult>;
  /**
   * Replaces the text of one of the bot's own messages and takes its buttons
   * away (no `reply_markup`), so a notice that was answered shows what
   * became of it and offers nothing any more.
   */
  editMessageText(input: {
    chatId: string;
    messageId: string;
    text: string;
    html?: boolean;
  }): Promise<TelegramSendResult>;
  /** Takes the buttons away from one of the bot's own messages and leaves its text. */
  removeKeyboard(input: { chatId: string; messageId: string }): Promise<TelegramSendResult>;
  /** Shows "typing..." in the chat for about five seconds, or until the next message. */
  sendChatAction(input: { chatId: string; action: 'typing' }): Promise<TelegramSendResult>;
  /**
   * Sends a picture (`photo`) or any file (`document`) as a multipart
   * upload, without a caption: the words of a run's answer travel as its
   * own messages. `voice` is an MP3 Telegram plays as a voice message.
   */
  sendFile(input: {
    chatId: string;
    as: 'photo' | 'document' | 'voice';
    bytes: Uint8Array;
    filename: string;
    mimeType: string;
  }): Promise<TelegramSendResult>;
  /**
   * Fetches a file the person sent (phase C): `getFile` for its path, then
   * the file itself, streamed and cut off past `maxBytes` and after
   * `timeoutMs`. The bytes come back unjudged; what they are is the upload's
   * question. A failure is a kind and nothing else, never an address.
   */
  downloadFile(input: {
    fileId: string;
    maxBytes: number;
    timeoutMs?: number;
  }): Promise<TelegramDownloadResult>;
}

export type TelegramDownloadResult =
  | { ok: true; bytes: Buffer }
  /**
   * `too_large`: over `maxBytes` by Telegram's word or while streaming.
   * `retry`: worth another try later (a 429, a 5xx, the network, the timeout).
   * `refused`: Telegram will not hand it over (gone, or a path this client does not fetch).
   */
  | { ok: false; reason: 'too_large' | 'retry' | 'refused'; detail: string };

/** How long one file may take to arrive, `getFile` included. */
export const TELEGRAM_DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * The path `getFile` names. Relative and plain: a self-hosted server in
 * `--local` mode answers with an absolute path on its own disk, which this
 * client does not read, and nothing may climb out of `/file/bot<token>/`.
 */
const FILE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,512}$/;

export function isSafeTelegramFilePath(path: string): boolean {
  return FILE_PATH.test(path);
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

/** One Bot API call as the client makes it: method, payload, deadline. */
type BotApiCall = (
  method: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
) => Promise<TelegramSendResult>;

/** Buttons under a message as the Bot API takes them, or nothing (ADR-137). */
function replyMarkup(keyboard: TelegramInlineKeyboard | undefined): Record<string, unknown> {
  if (keyboard === undefined || keyboard.length === 0) return {};
  return {
    reply_markup: {
      inline_keyboard: keyboard.map((row) =>
        row.map((button) => ({ text: button.text, callback_data: button.callbackData })),
      ),
    },
  };
}

/** Answering a press and changing the message it was under (ADR-137). */
function buttonMethods(
  call: BotApiCall,
): Pick<TelegramClient, 'answerCallbackQuery' | 'removeKeyboard' | 'editMessageText'> {
  return {
    async answerCallbackQuery({ callbackQueryId, text }) {
      return call(
        'answerCallbackQuery',
        { callback_query_id: callbackQueryId, text: text.slice(0, 200) },
        CHAT_ACTION_TIMEOUT_MS,
      );
    },
    async removeKeyboard({ chatId, messageId }) {
      return call(
        'editMessageReplyMarkup',
        { chat_id: chatId, message_id: Number(messageId), reply_markup: { inline_keyboard: [] } },
        CHAT_ACTION_TIMEOUT_MS,
      );
    },
    async editMessageText({ chatId, messageId, text, html }) {
      return call(
        'editMessageText',
        {
          chat_id: chatId,
          message_id: Number(messageId),
          text,
          ...(html === true ? { parse_mode: 'HTML' } : {}),
          link_preview_options: { is_disabled: true },
        },
        TIMEOUT_MS,
      );
    },
  };
}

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

  async function readCapped(
    response: Response,
    maxBytes: number,
  ): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: 'too_large' }> {
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: 'too_large' };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (reader === undefined) return { ok: true, bytes: Buffer.alloc(0) };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
    return { ok: true, bytes: Buffer.concat(chunks) };
  }

  type Refusal = Extract<TelegramDownloadResult, { ok: false }>;

  /** `getFile`: where the file lies, if Telegram hands it over at this size. */
  async function filePathOf(
    fileId: string,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<{ path: string } | Refusal> {
    const response = await doFetch(`${baseUrl}/bot${options.token}/getFile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
      signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const answer = classifyTelegramAnswer(response.status, body);
    if (!answer.ok) {
      // "file is too big" is a 400; it is the one refusal worth naming.
      if (/too big/i.test(readAnswer(body).description ?? '')) {
        return { ok: false, reason: 'too_large', detail: 'telegram_too_big' };
      }
      return { ok: false, reason: answer.retry ? 'retry' : 'refused', detail: answer.reason };
    }
    const result = (body as { result?: { file_path?: unknown; file_size?: unknown } }).result;
    if (typeof result?.file_size === 'number' && result.file_size > maxBytes) {
      return { ok: false, reason: 'too_large', detail: 'declared_size' };
    }
    if (typeof result?.file_path !== 'string' || !isSafeTelegramFilePath(result.file_path)) {
      return { ok: false, reason: 'refused', detail: 'file_path_invalid' };
    }
    return { path: result.file_path };
  }

  /** The file itself, streamed and cut off past `maxBytes`. */
  async function fileBody(
    path: string,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<TelegramDownloadResult> {
    const response = await doFetch(`${baseUrl}/file/bot${options.token}/${path}`, {
      method: 'GET',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const retry = response.status === 429 || response.status >= 500;
      return {
        ok: false,
        reason: retry ? 'retry' : 'refused',
        detail: `telegram_${response.status}`,
      };
    }
    const read = await readCapped(response, maxBytes);
    if (!read.ok) return { ok: false, reason: 'too_large', detail: 'streamed_size' };
    if (read.bytes.byteLength === 0) return { ok: false, reason: 'refused', detail: 'empty' };
    return read;
  }

  async function downloadFile(input: {
    fileId: string;
    maxBytes: number;
    timeoutMs?: number;
  }): Promise<TelegramDownloadResult> {
    // One deadline for both calls: the file has a minute, however it is spent.
    const signal = AbortSignal.timeout(input.timeoutMs ?? TELEGRAM_DOWNLOAD_TIMEOUT_MS);
    try {
      const located = await filePathOf(input.fileId, input.maxBytes, signal);
      if (!('path' in located)) return located;
      return await fileBody(located.path, input.maxBytes, signal);
    } catch {
      // As in `call`: a fetch error, an abort included, may quote the
      // address, and the address holds the token. Only the kind leaves.
      return { ok: false, reason: 'retry', detail: 'network' };
    }
  }

  return {
    downloadFile,
    async sendFile({ chatId, as, bytes, filename, mimeType }) {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append(as, new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/bot${options.token}/${FILE_METHODS[as]}`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
        });
      } catch {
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
    async sendMessage({ chatId, text, html, keyboard }) {
      return call(
        'sendMessage',
        {
          chat_id: chatId,
          text,
          // Without `html`, plain text: nothing in it can be read as markup.
          ...(html === true ? { parse_mode: 'HTML' } : {}),
          link_preview_options: { is_disabled: true },
          ...replyMarkup(keyboard),
        },
        TIMEOUT_MS,
      );
    },
    ...buttonMethods(call),
    async sendChatAction({ chatId, action }) {
      return call('sendChatAction', { chat_id: chatId, action }, CHAT_ACTION_TIMEOUT_MS);
    },
  };
}
