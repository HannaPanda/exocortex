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

describe('downloadFile', () => {
  /** A Bot API stand-in: `getFile` names `filePath`, the file route serves `body`. */
  function botApi(input: {
    filePath?: unknown;
    declaredSize?: number;
    body?: Uint8Array | ReadableStream<Uint8Array>;
    getFileStatus?: number;
    getFileDescription?: string;
    fileStatus?: number;
    contentLength?: string;
  }) {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string, _init: RequestInit) => {
      urls.push(url);
      if (url.endsWith('/getFile')) {
        const status = input.getFileStatus ?? 200;
        return new Response(
          JSON.stringify(
            status === 200
              ? {
                  ok: true,
                  result: {
                    file_id: 'f',
                    file_path: input.filePath ?? 'photos/file_1.jpg',
                    ...(input.declaredSize === undefined ? {} : { file_size: input.declaredSize }),
                  },
                }
              : { ok: false, error_code: status, description: input.getFileDescription ?? 'x' },
          ),
          { status },
        );
      }
      const headers: Record<string, string> = {};
      if (input.contentLength !== undefined) headers['content-length'] = input.contentLength;
      return new Response(input.body ?? new Uint8Array([1, 2, 3]), {
        status: input.fileStatus ?? 200,
        headers,
      });
    });
    return { fetch, urls };
  }

  it('asks getFile for the path and fetches the file from the file route', async () => {
    const api = botApi({ body: new Uint8Array([9, 8, 7]) });
    const client = createTelegramClient({ token: TOKEN, fetch: api.fetch });
    const result = await client.downloadFile({ fileId: 'f', maxBytes: 10 });
    expect(result).toEqual({ ok: true, bytes: Buffer.from([9, 8, 7]) });
    expect(api.urls).toEqual([
      `https://api.telegram.org/bot${TOKEN}/getFile`,
      `https://api.telegram.org/file/bot${TOKEN}/photos/file_1.jpg`,
    ]);
    const asked = JSON.parse(String(api.fetch.mock.calls[0]?.[1]?.body)) as unknown;
    expect(asked).toEqual({ file_id: 'f' });
  });

  it('refuses a file over the limit by Telegram’s word, by its header and while streaming', async () => {
    const declared = botApi({ declaredSize: 21 });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: declared.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toEqual({ ok: false, reason: 'too_large', detail: 'declared_size' });
    // Not fetched at all when getFile already said so.
    expect(declared.urls).toHaveLength(1);

    const tooBig = botApi({
      getFileStatus: 400,
      getFileDescription: 'Bad Request: file is too big',
    });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: tooBig.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toMatchObject({ ok: false, reason: 'too_large' });

    const header = botApi({ contentLength: '5000', body: new Uint8Array(10) });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: header.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toMatchObject({ ok: false, reason: 'too_large' });

    // A server that names no size and keeps sending is cut off past the limit.
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(8));
      },
    });
    const streamed = botApi({ body: endless });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: streamed.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toEqual({ ok: false, reason: 'too_large', detail: 'streamed_size' });
    expect(pulled).toBeLessThan(10);
  });

  it('fetches no path that is absolute or climbs out of the file route', async () => {
    for (const filePath of ['/var/lib/telegram-bot-api/x.jpg', '../bot123/getMe', 'a/../../b', 7]) {
      const api = botApi({ filePath });
      const result = await createTelegramClient({ token: TOKEN, fetch: api.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      });
      expect(result).toEqual({ ok: false, reason: 'refused', detail: 'file_path_invalid' });
      expect(api.urls).toHaveLength(1);
    }
  });

  it('reads a busy or failing server as worth another try, a refusal as final', async () => {
    const busy = botApi({ fileStatus: 502 });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: busy.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toEqual({ ok: false, reason: 'retry', detail: 'telegram_502' });
    const gone = botApi({ getFileStatus: 400, getFileDescription: 'Bad Request: wrong file_id' });
    expect(
      await createTelegramClient({ token: TOKEN, fetch: gone.fetch }).downloadFile({
        fileId: 'f',
        maxBytes: 20,
      }),
    ).toEqual({ ok: false, reason: 'refused', detail: 'telegram_400' });
  });

  it('never lets the token out of a failed or timed-out download', async () => {
    const failing = vi.fn(async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    });
    const failed = await createTelegramClient({ token: TOKEN, fetch: failing }).downloadFile({
      fileId: 'f',
      maxBytes: 20,
    });
    expect(failed).toEqual({ ok: false, reason: 'retry', detail: 'network' });
    expect(JSON.stringify(failed)).not.toContain(TOKEN);

    // The file route hangs until the deadline aborts it.
    const hanging = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/getFile')) {
        return new Response(JSON.stringify({ ok: true, result: { file_path: 'documents/a.pdf' } }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException(`aborted ${url}`, 'TimeoutError')),
        );
      });
    });
    const timedOut = await createTelegramClient({ token: TOKEN, fetch: hanging }).downloadFile({
      fileId: 'f',
      maxBytes: 20,
      timeoutMs: 20,
    });
    expect(timedOut).toEqual({ ok: false, reason: 'retry', detail: 'network' });
    expect(JSON.stringify(timedOut)).not.toContain(TOKEN);
  });
});

describe('sendFile', () => {
  it('uploads a picture as multipart to sendPhoto, a file to sendDocument', async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const client = createTelegramClient({ token: TOKEN, fetch });
    const bytes = new Uint8Array([137, 80, 78, 71]);
    expect(
      await client.sendFile({
        chatId: '42',
        as: 'photo',
        bytes,
        filename: 'ki-bild.png',
        mimeType: 'image/png',
      }),
    ).toEqual({ ok: true });
    await client.sendFile({
      chatId: '42',
      as: 'document',
      bytes,
      filename: 'ki-bild.webp',
      mimeType: 'image/webp',
    });
    expect(fetch.mock.calls[0]?.[0]).toMatch(/\/sendPhoto$/);
    expect(fetch.mock.calls[1]?.[0]).toMatch(/\/sendDocument$/);
    const form = fetch.mock.calls[0]?.[1]?.body as FormData;
    expect(form.get('chat_id')).toBe('42');
    const file = form.get('photo') as File;
    expect(file.name).toBe('ki-bild.png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it('never lets the token out of a failed upload', async () => {
    const fetch = vi.fn(async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    });
    const result = await createTelegramClient({ token: TOKEN, fetch }).sendFile({
      chatId: '42',
      as: 'photo',
      bytes: new Uint8Array([1]),
      filename: 'x.png',
      mimeType: 'image/png',
    });
    expect(result).toMatchObject({ ok: false, retry: true, reason: 'network' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
