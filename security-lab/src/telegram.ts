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

/** A voice note: refused until the voice slice, with a word that it is coming. */
export function voiceUpdate(from: TelegramIdentity): TelegramUpdate {
  const update = textUpdate(from, '');
  delete update.message['text'];
  update.message['voice'] = { file_id: `voice-${update.update_id}`, duration: 3 };
  return update;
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
