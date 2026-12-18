import { describe, expect, it, vi } from 'vitest';

import { classifyTelegramAnswer, createTelegramClient } from './telegram-api';

// Built at run time, so no token-shaped literal sits in the repository.
const TOKEN = `${'1'.repeat(9)}:${'Zz_-y'.repeat(7)}`;

describe('classifyTelegramAnswer', () => {
  it('reads success', () => {
    expect(classifyTelegramAnswer(200, { ok: true, result: {} })).toEqual({ ok: true });
  });

  it('waits as long as Telegram asks after a 429', () => {
    expect(
      classifyTelegramAnswer(429, { ok: false, error_code: 429, parameters: { retry_after: 7 } }),
    ).toEqual({ ok: false, retry: true, retryAfterMs: 7000, reason: 'telegram_429' });
  });

  it('retries a server error, and gives up on a refusal', () => {
    expect(classifyTelegramAnswer(502, null)).toMatchObject({ ok: false, retry: true });
    expect(
      classifyTelegramAnswer(403, { ok: false, error_code: 403, description: 'bot was blocked' }),
    ).toEqual({ ok: false, retry: false, reason: 'telegram_403' });
    expect(classifyTelegramAnswer(400, { ok: false, error_code: 400 })).toMatchObject({
      retry: false,
    });
  });

  it('names a refusal to read the markup, so the part can go again as plain text', () => {
    expect(
      classifyTelegramAnswer(400, {
        ok: false,
        error_code: 400,
        description:
          'Bad Request: can\'t parse entities: Unsupported start tag "x" at byte offset 3',
      }),
    ).toEqual({ ok: false, retry: false, reason: 'telegram_parse' });
  });
});

describe('createTelegramClient', () => {
  it('sends plain text without a parse mode', async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const client = createTelegramClient({ token: TOKEN, fetch });
    expect(await client.sendMessage({ chatId: '42', text: '<b>x</b>' })).toEqual({ ok: true });
    const init = fetch.mock.calls[0]?.[1];
    const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({ chat_id: '42', text: '<b>x</b>' });
    expect(sent).not.toHaveProperty('parse_mode');
  });

  it('asks Telegram to read HTML when told to', async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const client = createTelegramClient({ token: TOKEN, fetch });
    await client.sendMessage({ chatId: '42', text: '<b>x</b>', html: true });
    const sent = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({ parse_mode: 'HTML' });
  });

  it('sends a chat action', async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const client = createTelegramClient({ token: TOKEN, fetch });
    expect(await client.sendChatAction({ chatId: '42', action: 'typing' })).toEqual({ ok: true });
    expect(fetch.mock.calls[0]?.[0]).toMatch(/\/sendChatAction$/);
    const sent = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(sent).toEqual({ chat_id: '42', action: 'typing' });
  });

  it('speaks to Telegram unless another Bot API server is configured', async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    await createTelegramClient({ token: TOKEN, fetch }).sendMessage({ chatId: '42', text: 'x' });
    await createTelegramClient({
      token: TOKEN,
      baseUrl: 'http://bot-api.internal:8081/',
      fetch,
    }).sendMessage({ chatId: '42', text: 'x' });
    expect(fetch.mock.calls[0]?.[0]).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(fetch.mock.calls[1]?.[0]).toBe(`http://bot-api.internal:8081/bot${TOKEN}/sendMessage`);
  });

  it('never lets the address, and with it the token, out of a failed request', async () => {
    const fetch = vi.fn(async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    });
    const client = createTelegramClient({ token: TOKEN, fetch });
    const result = await client.sendMessage({ chatId: '42', text: 'x' });
    expect(result).toEqual({ ok: false, retry: true, retryAfterMs: null, reason: 'network' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
