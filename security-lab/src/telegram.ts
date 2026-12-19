/**
 * Telegram as the lab plays it (issue #211): the updates Telegram would post
 * to the webhook, and the Bot API the worker sends to, which in the lab is a
 * recording stand-in on the target (`target/main.mjs`, `TELEGRAM_API_BASE_URL`).
 *
 * The ids are synthetic and new on every run, so one run never meets the
 * links of an earlier one. Nothing here reaches Telegram, and nothing needs
 * the bot token: the suite only ever plays Telegram's side of the webhook.
 */
import { randomInt } from 'node:crypto';

import { LAB_ORIGIN, LAB_TARGET_CONTROL } from './lab-constants.mjs';
import { eventually, expectStatus, labRequest, type Principal } from './lab-http';

export const WEBHOOK_PATH = '/api/channels/telegram/webhook';
export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/** The webhook secret `.env.lab` holds, handed to the runner by compose. */
export function webhookSecret(): string {
  const secret = process.env['LAB_TELEGRAM_WEBHOOK_SECRET'];
  if (secret === undefined || secret.length === 0) {
    throw new Error('LAB_TELEGRAM_WEBHOOK_SECRET is not set; start the suite with lab.sh test');
  }
  return secret;
}

/** A Telegram account: its user id, which is also the id of its private chat with the bot. */
export interface TelegramIdentity {
  id: number;
  name: string;
}

export function telegramIdentity(name: string): TelegramIdentity {
  return { id: randomInt(1_000_000_000, 2_000_000_000), name };
}

/** Update ids rise within a run, as Telegram's do, from a start no earlier run used. */
let nextUpdateId = randomInt(100_000_000, 1_000_000_000);
let nextMessageId = 1;

export interface TelegramUpdate {
  update_id: number;
  message: Record<string, unknown>;
}

/** A button press as Telegram posts it (ADR-137). */
export interface PressUpdate {
  update_id: number;
  callback_query: Record<string, unknown>;
}

/**
 * A press on a button under one of the bot's messages (ADR-137), as Telegram
 * posts it: `from` pressed `data` under message `messageId` in `chat` (the
 * presser's own private chat unless named). Every press gets a fresh update
 * id, so pressing the same value twice is two updates, the replay a case
 * wants to show refused.
 */
export function pressUpdate(
  from: TelegramIdentity,
  data: string,
  messageId: number,
  chat: TelegramIdentity = from,
): PressUpdate {
  nextUpdateId += 1;
  return {
    update_id: nextUpdateId,
    callback_query: {
      id: `press-${nextUpdateId}`,
      from: { id: from.id, is_bot: false, first_name: from.name, language_code: 'de' },
      message: {
        message_id: messageId,
        chat: { id: chat.id, type: 'private', first_name: chat.name },
        date: Math.floor(Date.now() / 1000),
        text: 'Freigabe',
      },
      chat_instance: String(chat.id),
      data,
    },
  };
}

/** The answers to presses (`answerCallbackQuery`), by press id. */
export async function pressAnswers(): Promise<BotApiCall[]> {
  return (await botApiCalls()).filter((call) => call.method === 'answerCallbackQuery');
}

/**
 * A private text message from `from`, in its own chat unless `chat` names
 * another. `extra` lays further message fields over it: a forward's origin,
 * the message a reply quotes, a group chat.
 */
export function textUpdate(
  from: TelegramIdentity,
  text: string,
  extra: Record<string, unknown> = {},
): TelegramUpdate {
  nextUpdateId += 1;
  nextMessageId += 1;
  return {
    update_id: nextUpdateId,
    message: {
      message_id: nextMessageId,
      from: { id: from.id, is_bot: false, first_name: from.name, language_code: 'de' },
      chat: { id: from.id, type: 'private', first_name: from.name },
      date: Math.floor(Date.now() / 1000),
      text,
      ...extra,
    },
  };
}

/**
 * A message carrying a file (phase C): `photo` or `document` with its
 * Telegram handle, and the caption in `caption`. `extra` as above: an album's
 * `media_group_id`, a forward's origin.
 */
export function fileUpdate(
  from: TelegramIdentity,
  file:
    | { kind: 'photo'; fileId: string; size?: number }
    | { kind: 'document'; fileId: string; name: string; size?: number; mimeType?: string },
  caption: string | null,
  extra: Record<string, unknown> = {},
): TelegramUpdate {
  const update = textUpdate(from, '', extra);
  delete update.message['text'];
  update.message[file.kind] =
    file.kind === 'photo'
      ? [
          { file_id: `${file.fileId}-thumb`, width: 90, height: 90, file_size: 100 },
          { file_id: file.fileId, width: 640, height: 640, file_size: file.size ?? 1000 },
        ]
      : {
          file_id: file.fileId,
          file_name: file.name,
          mime_type: file.mimeType ?? 'application/octet-stream',
          file_size: file.size ?? 1000,
        };
  if (caption !== null) update.message['caption'] = caption;
  return update;
}

/**
 * A voice note (ADR-136). `fileId` names the file the stand-in serves for it;
 * without one the file exists nowhere, which is what a case wants that
 * shows it is never fetched.
 */
export function voiceUpdate(
  from: TelegramIdentity,
  options: { fileId?: string; duration?: number; forwarded?: boolean } = {},
): TelegramUpdate {
  const update = textUpdate(from, '');
  delete update.message['text'];
  update.message['voice'] = {
    file_id: options.fileId ?? `voice-${update.update_id}`,
    duration: options.duration ?? 3,
    mime_type: 'audio/ogg',
    file_size: 200,
  };
  if (options.forwarded === true) {
    update.message['forward_origin'] = { type: 'hidden_user', sender_user_name: 'Jemand' };
    update.message['forward_date'] = Math.floor(Date.now() / 1000) - 60;
  }
  return update;
}

function oggPage(type: number, granule: bigint, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(27 + 1);
  header.set(new TextEncoder().encode('OggS'), 0);
  header[4] = 0;
  header[5] = type;
  new DataView(header.buffer).setBigUint64(6, granule, true);
  header[26] = 1;
  header[27] = payload.length;
  const page = new Uint8Array(header.length + payload.length);
  page.set(header, 0);
  page.set(payload, header.length);
  return page;
}

/**
 * A voice message the lab's offline engine can hear (`MockTranscriber`): an
 * Ogg/Opus container that reads as `seconds` long, whose last page carries
 * `MOCK-SPEECH: <words>`, the words the engine answers with. No sound in it;
 * the lab calls no model.
 */
export function fakeVoice(words: string, seconds = 3): Uint8Array {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode('OpusHead'), 0);
  head[8] = 1;
  head[9] = 1;
  new DataView(head.buffer).setUint32(12, 48_000, true);
  const speech = new TextEncoder().encode(`MOCK-SPEECH: ${words}\n`.slice(0, 250));
  const first = oggPage(2, 0n, head);
  const last = oggPage(4, BigInt(seconds * 48_000), speech);
  const bytes = new Uint8Array(first.length + last.length);
  bytes.set(first, 0);
  bytes.set(last, first.length);
  return bytes;
}

/**
 * Makes the stand-in hand `bytes` over for `fileId`, the way Telegram serves
 * a file a person sent: `getFile` names `path`, the file route serves it.
 */
export async function registerFile(fileId: string, path: string, bytes: Uint8Array): Promise<void> {
  const response = await fetch(`${LAB_TARGET_CONTROL}/telegram/files`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileId, path, base64: Buffer.from(bytes).toString('base64') }),
  });
  if (response.status !== 204) throw new Error(`/telegram/files answered ${response.status}`);
}

/** Every fetch of a file: `getFile` by id, the file route by path. */
export async function fileFetches(): Promise<BotApiCall[]> {
  return (await botApiCalls()).filter(
    (call) => call.method === 'getFile' || call.method === 'file',
  );
}

/** Files the bot sent (`sendPhoto`, `sendDocument`), optionally only to one chat. */
export async function sentFiles(chat?: TelegramIdentity): Promise<BotApiCall[]> {
  return (await botApiCalls()).filter(
    (call) =>
      (call.method === 'sendPhoto' || call.method === 'sendDocument') &&
      (chat === undefined || call.chatId === String(chat.id)),
  );
}

export interface WebhookResponse {
  status: number;
  text: string;
}

/**
 * Posts to the webhook as Telegram does: no cookie, no origin, the secret in
 * its header (or `secret` instead, or none with `null`).
 */
export async function postWebhook(
  body: unknown,
  options: { secret?: string | null; path?: string; rawBody?: string } = {},
): Promise<WebhookResponse> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const secret = options.secret === undefined ? webhookSecret() : options.secret;
  if (secret !== null) headers[SECRET_HEADER] = secret;
  const response = await fetch(`${LAB_ORIGIN}${options.path ?? WEBHOOK_PATH}`, {
    method: 'POST',
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

/** One call the worker made to the Bot API, as the stand-in recorded it. */
export interface BotApiCall {
  method: string;
  chatId: string;
  text: string | null;
  parseMode: string | null;
  /** `getFile`: the file id asked for. */
  fileId: string | null;
  /** `sendPhoto`, `sendDocument`: the file's name and size. */
  filename: string | null;
  bytes: number | null;
  /** Buttons under a message (ADR-137): their words and the value a press hands back. */
  keyboard: { text: string; data: string }[] | null;
  /** `answerCallbackQuery`: which press it answered. */
  callbackQueryId: string | null;
  /** `editMessageText`, `editMessageReplyMarkup`: which message. */
  messageId: number | null;
  status: number;
}

export async function botApiCalls(): Promise<BotApiCall[]> {
  const response = await fetch(`${LAB_TARGET_CONTROL}/telegram`);
  if (!response.ok) throw new Error(`The Bot API stand-in answered ${response.status}`);
  return ((await response.json()) as { calls: BotApiCall[] }).calls;
}

/** Messages the bot sent (not chat actions), optionally only to one chat. */
export async function sentMessages(chat?: TelegramIdentity | number): Promise<BotApiCall[]> {
  const chatId = chat === undefined ? null : String(typeof chat === 'number' ? chat : chat.id);
  return (await botApiCalls()).filter(
    (call) => call.method === 'sendMessage' && (chatId === null || call.chatId === chatId),
  );
}

/** Makes the next `times` messages to `chat` answer 429 with Telegram's `retry_after`. */
export async function failNextMessages(
  chat: TelegramIdentity,
  options: { times: number; retryAfter: number },
): Promise<void> {
  const response = await fetch(`${LAB_TARGET_CONTROL}/telegram/fail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatId: chat.id, status: 429, ...options }),
  });
  if (response.status !== 204) throw new Error(`/telegram/fail answered ${response.status}`);
}

export async function resetBotApi(): Promise<void> {
  const response = await fetch(`${LAB_TARGET_CONTROL}/telegram/reset`, { method: 'POST' });
  if (response.status !== 204) throw new Error(`/telegram/reset answered ${response.status}`);
}

/** Waits until a message to `chat` after the first `after` of them satisfies `match`. */
export async function waitForMessage(
  chat: TelegramIdentity,
  after: number,
  match: (text: string) => boolean = () => true,
  timeoutMs = 30_000,
): Promise<BotApiCall | null> {
  let found: BotApiCall | null = null;
  await eventually(
    async () => {
      const messages = (await sentMessages(chat)).slice(after);
      found = messages.find((call) => call.status === 200 && match(call.text ?? '')) ?? null;
      return found !== null;
    },
    timeoutMs,
    200,
  );
  return found;
}

/** What `GET /api/me/channels/telegram` says about the caller's link. */
export interface TelegramStatus {
  available: boolean;
  link: {
    workspaceId: string | null;
    effectiveWorkspaceId: string | null;
    conversationId: string | null;
    /** The approval buttons under a notice (ADR-137). */
    approvalButtons: boolean;
  } | null;
}

export async function linkStatus(as: Principal): Promise<TelegramStatus> {
  return expectStatus(
    await labRequest<TelegramStatus>(as, 'GET', '/api/me/channels/telegram'),
    200,
  );
}

/**
 * Links `identity` to the person signed in as `as`, the way a person does
 * it: a code made in the settings, sent to the bot as `/start CODE`.
 */
export async function link(as: Principal, identity: TelegramIdentity): Promise<void> {
  const issued = expectStatus(
    await labRequest<{ code: string }>(as, 'POST', '/api/me/channels/telegram/pairing-code'),
    201,
  );
  const response = await postWebhook(textUpdate(identity, `/start ${issued.code}`));
  if (response.status !== 200) throw new Error(`The webhook answered ${response.status}`);
  const linked = await eventually(async () => (await linkStatus(as)).link !== null, 20_000, 200);
  if (!linked) throw new Error(`${identity.name} was not linked`);
}
