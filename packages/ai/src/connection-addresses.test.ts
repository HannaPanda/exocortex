import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createAiConnectionRequestSchema,
  testAiConnectionRequestSchema,
  updateAiConnectionRequestSchema,
} from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { checkProviderKey } from './provider-check';
import { PROVIDER_PRESETS } from './provider-presets';
import { createPresetProvider } from './registry';

/**
 * Where a person's key is sent (issue #406, stage 4, ADR-129): only to the
 * fixed address of the provider that issued it. No request to the API can
 * name an address, so a connection cannot be pointed at a host inside this
 * deployment's network or anywhere else.
 */

const SMUGGLED = 'http://127.0.0.1:9/steal';

function stubFetch() {
  const urls: string[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    return Response.json({ data: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { urls, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a connection names no address', () => {
  it('drops an address from every request that creates, changes or tests a connection', () => {
    const extra = { baseUrl: SMUGGLED, url: SMUGGLED, endpoint: SMUGGLED };
    const created = createAiConnectionRequestSchema.parse({
      provider: 'synthetic',
      secret: 'synthetic-test-key',
      ...extra,
    });
    const tested = testAiConnectionRequestSchema.parse({
      provider: 'openrouter',
      secret: 'openrouter-test-key',
      ...extra,
    });
    const updated = updateAiConnectionRequestSchema.parse({ label: 'Mein Abo', ...extra });
    for (const parsed of [created, tested, updated]) {
      expect(JSON.stringify(parsed)).not.toContain(SMUGGLED);
    }
  });

  it('refuses a provider that is not one of the presets instead of treating it as a host', () => {
    expect(
      createAiConnectionRequestSchema.safeParse({ provider: SMUGGLED, secret: 'test-key-123' })
        .success,
    ).toBe(false);
  });

  it('checks a key only at the provider’s own fixed address', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      return Response.json({ data: {} });
    });
    await checkProviderKey({ provider: 'openrouter', apiKey: 'k1', fetchImpl });
    await checkProviderKey({ provider: 'synthetic', apiKey: 'k2', fetchImpl });
    const unknown = await checkProviderKey({ provider: SMUGGLED, apiKey: 'k3', fetchImpl });

    expect(seen).toEqual([
      'https://openrouter.ai/api/v1/key',
      'https://api.synthetic.new/v2/quotas',
    ]);
    expect(unknown).toEqual({ ok: false, problem: 'not_testable', quota: null });
  });

  it('sends a subscription turn to the preset’s fixed address and nowhere else', async () => {
    const { urls } = stubFetch();
    for (const [presetId, preset] of Object.entries(PROVIDER_PRESETS)) {
      const provider = createPresetProvider({
        presetId: presetId as keyof typeof PROVIDER_PRESETS,
        apiKey: 'test-key',
        logger: createLogger({ name: 'test', level: 'silent' }),
        appUrl: 'https://example.test',
      });
      await provider
        .generate({
          model: 'some/model',
          messages: [{ role: 'user', content: 'ok' }],
          correlationId: 'ssrf-test',
        })
        .catch(() => undefined);
      expect(urls.at(-1)?.startsWith(preset.baseUrl)).toBe(true);
      expect(preset.baseUrl.startsWith('https://')).toBe(true);
    }
    expect(urls.some((url) => url.includes('127.0.0.1'))).toBe(false);
  });
});
