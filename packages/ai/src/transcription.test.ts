import { afterEach, describe, expect, it, vi } from 'vitest';

import { type Logger } from '@exocortex/logger';

import {
  createTranscriber,
  MOCK_SPEECH_MARKER,
  MockTranscriber,
  openRouterAudioFormat,
  OpenRouterTranscriber,
} from './transcription';

/**
 * Speech to text over OpenRouter (issue #211, ADR-136): the audio goes as
 * `input_audio` in the body, never as an address; the configured provider
 * preferences travel along; the cost is read from `usage`; and a refusal
 * names no key.
 */

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;
const KEY = 'sk-or-v1-test-key-not-a-real-one';

afterEach(() => {
  vi.unstubAllGlobals();
});

function transcriber(): OpenRouterTranscriber {
  return new OpenRouterTranscriber({
    apiKey: KEY,
    baseUrl: 'https://openrouter.test/api/v1/',
    appUrl: 'https://exocortex.test',
    logger,
  });
}

describe('OpenRouterTranscriber', () => {
  it('sends the audio in the body with the routing, and reads text and cost', async () => {
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            text: '  Hallo Welt  ',
            usage: { seconds: 3.2, input_tokens: 0, output_tokens: 4, cost: 0.000508 },
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await transcriber().transcribe({
      audio: new Uint8Array([1, 2, 3]),
      format: 'mp4',
      model: 'openai/whisper-large-v3-turbo',
      routing: { data_collection: 'deny', zdr: true },
      correlationId: 'c1',
    });
    expect(result.text).toBe('Hallo Welt');
    expect(result.seconds).toBe(3.2);
    expect(result.usage).toMatchObject({
      provider: 'openrouter',
      model: 'openai/whisper-large-v3-turbo',
      providerCostMicroUsd: 508,
      outputTokens: 4,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://openrouter.test/api/v1/audio/transcriptions');
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'openai/whisper-large-v3-turbo',
      input_audio: { data: 'AQID', format: 'm4a' },
      provider: { data_collection: 'deny', zdr: true },
    });
    expect(JSON.stringify(sent)).not.toContain('http');
  });

  it('names the status of a refusal and never the key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { message: `bad key ${KEY}` } }), { status: 401 }),
        ),
      ),
    );
    const failure = await transcriber()
      .transcribe({ audio: new Uint8Array([1]), format: 'ogg', model: 'm', correlationId: 'c' })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'ai_provider_unavailable', status: 401 });
    expect(String((failure as Error).message)).not.toContain(KEY);
  });

  it('maps the containers to the route’s words', () => {
    expect(openRouterAudioFormat('mp4')).toBe('m4a');
    expect(openRouterAudioFormat('ogg')).toBe('ogg');
    expect(openRouterAudioFormat('webm')).toBe('webm');
  });
});

describe('the offline engine', () => {
  it('hears the words after the marker and pays nobody', async () => {
    const bytes = Buffer.concat([
      Buffer.from('OggS fake'),
      Buffer.from(`\n${MOCK_SPEECH_MARKER} Grüß dich\n`, 'utf8'),
    ]);
    const result = await new MockTranscriber().transcribe({
      audio: bytes,
      format: 'ogg',
      model: 'm',
      correlationId: 'c',
    });
    expect(result.text).toBe('Grüß dich');
    expect(result.usage.providerCostMicroUsd).toBe(0);
    expect(
      createTranscriber({ providerId: 'mock', apiKey: '', baseUrl: '', appUrl: '', logger })
        .provider,
    ).toBe('mock');
  });
});
