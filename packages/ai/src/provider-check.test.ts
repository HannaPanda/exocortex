import { describe, expect, it, vi } from 'vitest';

import { checkProviderKey } from './provider-check';

/** Answers every request with `respond()` and keeps the address and the headers. */
function fetchDouble(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  });
  return { calls, fetchImpl };
}

describe('checkProviderKey (issue #406)', () => {
  it("reads Synthetic's quota from its fixed address, as documented", async () => {
    const { calls, fetchImpl } = fetchDouble(() =>
      Response.json({
        subscription: { limit: 135, requests: 12, renewsAt: '2025-09-21T14:36:14.288Z' },
      }),
    );

    const result = await checkProviderKey({
      provider: 'synthetic',
      apiKey: 'synthetic-test-key',
      fetchImpl,
    });

    expect(calls[0]?.url).toBe('https://api.synthetic.new/v2/quotas');
    const headers = calls[0]?.init.headers as Record<string, string> | undefined;
    expect(headers?.Authorization).toBe('Bearer synthetic-test-key');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(result).toEqual({
      ok: true,
      problem: null,
      quota: {
        unit: 'requests',
        limit: 135,
        used: 12,
        remaining: 123,
        renewsAt: '2025-09-21T14:36:14.288Z',
      },
    });
  });

  it("reads what an OpenRouter key may still spend, and invents nothing it doesn't say", async () => {
    const { calls, fetchImpl } = fetchDouble(() =>
      Response.json({ data: { label: 'x', usage: 1.5, limit: null, limit_remaining: null } }),
    );
    const result = await checkProviderKey({ provider: 'openrouter', apiKey: 'k', fetchImpl });
    expect(calls[0]?.url).toBe('https://openrouter.ai/api/v1/key');
    expect(result.quota).toEqual({
      unit: 'usd',
      limit: null,
      used: 1.5,
      remaining: null,
      renewsAt: null,
    });
  });

  it('names a refused key, an empty account, a limit and an outage', async () => {
    for (const [status, problem] of [
      [401, 'invalid_key'],
      [403, 'invalid_key'],
      [402, 'no_credits'],
      [429, 'rate_limited'],
      [503, 'unreachable'],
    ] as const) {
      const { fetchImpl } = fetchDouble(() => new Response('{}', { status }));
      expect(
        await checkProviderKey({ provider: 'openrouter', apiKey: 'k', fetchImpl }),
      ).toMatchObject({ ok: false, problem });
    }
    const { fetchImpl } = fetchDouble(() => Promise.reject(new TypeError('fetch failed')));
    expect(await checkProviderKey({ provider: 'synthetic', apiKey: 'k', fetchImpl })).toEqual({
      ok: false,
      problem: 'unreachable',
      quota: null,
    });
  });

  it('takes an ElevenLabs key that may only speak for the good key it is', async () => {
    const answer = (status: string) =>
      fetchDouble(() => Response.json({ detail: { status } }, { status: 401 })).fetchImpl;
    const check = (fetchImpl: ReturnType<typeof answer>) =>
      checkProviderKey({ provider: 'elevenlabs', apiKey: 'k', fetchImpl });
    expect(await check(answer('missing_permissions'))).toEqual({
      ok: true,
      problem: null,
      quota: null,
    });
    expect(await check(answer('invalid_api_key'))).toMatchObject({ problem: 'invalid_key' });
  });

  it('makes no request for a provider without a free check', async () => {
    const { fetchImpl } = fetchDouble(() => Response.json({}));
    expect(await checkProviderKey({ provider: 'cline', apiKey: 'k', fetchImpl })).toEqual({
      ok: false,
      problem: 'not_testable',
      quota: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
