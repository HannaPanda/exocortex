import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { looksLikeBotChallenge } from './bot-challenge';
import { AiProviderError } from './provider';
import { createOptionalStealthWebFetcher, createStealthWebFetcher } from './stealth-fetch';

/**
 * The stealth fetch client and the bot-check reading (issue #407). The answer
 * below has the shape `deploy/stealth-fetch/server.py` gave for nowsecure.nl on
 * 2026-12-16.
 */

const logger = createLogger({ name: 'ai-test', level: 'silent' });

function respondWith(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const ANSWER = {
  status: 200,
  finalUrl: 'https://nowsecure.nl/',
  title: 'nowsecure.nl',
  description: null,
  markdown: 'NOWSECURE\n---------\n\n### by nodriver',
  links: [{ url: 'https://example.org/', text: 'Beispiel' }],
  blocked: false,
  refusedRequests: 0,
  tookMs: 3271,
};

describe('createStealthWebFetcher', () => {
  it('reads the service answer into a page', async () => {
    const fetch = respondWith(ANSWER);
    const fetcher = createStealthWebFetcher({ baseUrl: 'http://127.0.0.1:8092/', logger });
    const page = await fetcher.fetch({ url: 'https://nowsecure.nl/', timeoutMs: 30_000 });
    expect(page).toMatchObject({
      url: 'https://nowsecure.nl/',
      title: 'nowsecure.nl',
      statusCode: 200,
      blocked: false,
      refusedRequests: 0,
    });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:8092/fetch', expect.anything());
  });

  it.each([
    [403, 'address_refused', 'web_address_refused'],
    [502, 'fetch_failed', 'web_fetch_failed'],
    [503, 'busy', 'ai_provider_unavailable'],
    [504, 'timeout', 'ai_provider_unavailable'],
  ])('maps %s %s to %s', async (status, word, code) => {
    respondWith({ error: word }, status);
    const fetcher = createStealthWebFetcher({ baseUrl: 'http://127.0.0.1:8092', logger });
    await expect(fetcher.fetch({ url: 'https://example.org/' })).rejects.toMatchObject({ code });
  });

  it('reports an unreachable service as unavailable, never as a page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const fetcher = createStealthWebFetcher({ baseUrl: 'http://127.0.0.1:8092', logger });
    const failure = await fetcher.fetch({ url: 'https://example.org/' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AiProviderError);
    expect(failure).toMatchObject({ code: 'ai_provider_unavailable' });
  });

  it('is absent without a base URL', () => {
    expect(createOptionalStealthWebFetcher({ baseUrl: undefined, logger })).toBeNull();
    expect(createOptionalStealthWebFetcher({ baseUrl: '', logger })).toBeNull();
  });
});

describe('looksLikeBotChallenge', () => {
  it('recognises the pages Steel gets instead of the site', () => {
    expect(
      looksLikeBotChallenge({ statusCode: 200, title: 'Just a moment...', markdown: '' }),
    ).toBe(true);
    expect(
      looksLikeBotChallenge({
        statusCode: 403,
        title: 'www.example.org',
        markdown: 'Performing security verification\n\nThis website uses a security service.',
      }),
    ).toBe(true);
    expect(looksLikeBotChallenge({ statusCode: 429, title: null, markdown: 'Slow down' })).toBe(
      true,
    );
  });

  it('leaves a real page alone, a 503 included', () => {
    expect(
      looksLikeBotChallenge({ statusCode: 200, title: 'Example Domain', markdown: 'Text' }),
    ).toBe(false);
    expect(
      looksLikeBotChallenge({ statusCode: 503, title: 'Wartung', markdown: 'Bald wieder da.' }),
    ).toBe(false);
    expect(
      looksLikeBotChallenge({ statusCode: 403, title: 'Verboten', markdown: 'x'.repeat(5_000) }),
    ).toBe(false);
  });
});
