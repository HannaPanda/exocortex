import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  QUERY_FAILURES_BEFORE_PAUSE,
  QUERY_PAUSE_MS,
  QUERY_TIMEOUT_MS,
  QueryPause,
} from './embedding-patience';
import { createEmbeddingClient, OpenRouterEmbeddingProvider } from './embedding-provider';

const fail = (): Promise<never> => Promise.reject(new Error('down'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('QueryPause', () => {
  it('stops asking after repeated failures, tests once, and recovers', async () => {
    let now = 0;
    const pause = new QueryPause(() => now);
    const asked = vi.fn(fail);
    for (let index = 0; index < QUERY_FAILURES_BEFORE_PAUSE; index += 1) {
      await expect(pause.run(asked)).rejects.toThrow('down');
    }
    await expect(pause.run(asked)).rejects.toMatchObject({ code: 'ai_embedding_unavailable' });
    expect(asked).toHaveBeenCalledTimes(QUERY_FAILURES_BEFORE_PAUSE);

    now += QUERY_PAUSE_MS;
    let answer: (value: string) => void = () => undefined;
    const test = pause.run(() => new Promise<string>((resolve) => (answer = resolve)));
    await expect(pause.run(asked)).rejects.toMatchObject({ code: 'ai_embedding_unavailable' });
    answer('vector');
    await expect(test).resolves.toBe('vector');
    await expect(pause.run(() => Promise.resolve('next'))).resolves.toBe('next');
  });

  it('counts failures in a row only', async () => {
    const pause = new QueryPause();
    for (let round = 0; round < QUERY_FAILURES_BEFORE_PAUSE * 2; round += 1) {
      await expect(pause.run(fail)).rejects.toThrow('down');
      await expect(pause.run(() => Promise.resolve(1))).resolves.toBe(1);
    }
  });
});

describe('a hosted provider that never answers', () => {
  it('is given up on after the time limit, and then left alone for a while', async () => {
    // The real timer would take seconds: every limit asked for is over at once.
    const limits: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      return AbortSignal.abort(new DOMException('over', 'TimeoutError'));
    });
    const request = vi.fn((_url: string, init: RequestInit) =>
      Promise.reject(init.signal?.reason as Error),
    );
    vi.stubGlobal('fetch', request);
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const client = createEmbeddingClient({
      openrouter: new OpenRouterEmbeddingProvider({
        apiKey: 'k',
        baseUrl: 'https://provider.test',
        logger: logger as never,
        appUrl: 'https://app.test',
      }),
      local: null,
    })!;
    const ask = (purpose: 'query' | 'document') =>
      client.embed({ texts: ['a'], model: 'm', correlationId: 'c', purpose, workspaceId: 'w' });

    for (let index = 0; index < QUERY_FAILURES_BEFORE_PAUSE + 2; index += 1) {
      await expect(ask('query')).rejects.toMatchObject({ code: 'ai_embedding_unavailable' });
    }
    expect(request).toHaveBeenCalledTimes(QUERY_FAILURES_BEFORE_PAUSE);
    expect(limits).toEqual(Array(QUERY_FAILURES_BEFORE_PAUSE).fill(QUERY_TIMEOUT_MS));

    // A page being indexed is not held back by what searches ran into.
    await expect(ask('document')).rejects.toMatchObject({ code: 'ai_embedding_unavailable' });
    expect(request).toHaveBeenCalledTimes(QUERY_FAILURES_BEFORE_PAUSE + 1);
  });
});
