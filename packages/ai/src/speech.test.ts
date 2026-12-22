import { describe, expect, it, vi } from 'vitest';

import { checkProviderKey } from './provider-check';
import {
  ElevenLabsEngine,
  elevenLabsFailure,
  speakWithVoice,
  SpeechEngineError,
  type SpeechFailure,
} from './speech';

const KEY = 'elevenlabs-key-for-tests';

function engine(...answers: Response[]) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error('unexpected call');
    return answer;
  });
  return { fetchImpl, engine: new ElevenLabsEngine(KEY, fetchImpl) };
}

const speakInput = {
  text: 'Hallo',
  voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  model: 'eleven_flash_v2_5',
  signal: new AbortController().signal,
};

describe('ElevenLabsEngine', () => {
  it('sends the key as a header only, follows nothing and hands the sound on', async () => {
    const test = engine(new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } }));
    const stream = await test.engine.speak(speakInput);
    expect(await new Response(stream).text()).toBe('mp3');
    const [url, init] = test.fetchImpl.mock.calls[0]!;
    expect(url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/stream?output_format=mp3_44100_128',
    );
    expect(url).not.toContain(KEY);
    expect(init.headers).toMatchObject({ 'xi-api-key': KEY });
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toEqual({ text: 'Hallo', model_id: 'eleven_flash_v2_5' });
  });

  it('names a refusal by kind and never quotes the provider', async () => {
    const test = engine(
      Response.json({ detail: { status: 'quota_exceeded', message: 'Hallo' } }, { status: 401 }),
    );
    const error = await test.engine.speak(speakInput).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(SpeechEngineError);
    expect(error).toMatchObject({ failure: 'quota', status: 401 });
    expect((error as Error).message).not.toContain('Hallo');
  });

  it.each([
    [401, null, 'key_refused'],
    [401, { detail: { status: 'missing_permissions' } }, 'failed'],
    [402, null, 'quota'],
    [404, { detail: { code: 'voice_not_found' } }, 'voice_not_found'],
    [429, null, 'rate_limited'],
    [500, 'broken', 'failed'],
  ])('reads %i as %s', (status, body, failure) => {
    expect(elevenLabsFailure(status, body)).toBe(failure);
  });

  it('reads the voices page by page', async () => {
    const test = engine(
      Response.json({
        voices: [{ voice_id: 'a', name: ' Ada ', labels: { language: 'de' } }, { name: 'ohne' }],
        has_more: true,
        next_page_token: 'n/1',
      }),
      Response.json({ voices: [{ voice_id: 'b', name: 'Bob' }], has_more: false }),
    );
    expect(await test.engine.voices()).toEqual([
      { id: 'a', name: 'Ada', language: 'de' },
      { id: 'b', name: 'Bob', language: null },
    ]);
    expect(test.fetchImpl.mock.calls[1]?.[0]).toContain('next_page_token=n%2F1');
  });
});

describe('speakWithVoice', () => {
  const input = { text: 'x', voiceId: 'mine', model: 'm', signal: new AbortController().signal };
  const engine = (missing: readonly string[], failure: SpeechFailure = 'voice_not_found') => {
    const asked: string[] = [];
    const speak = (call: { voiceId: string }) => {
      asked.push(call.voiceId);
      return missing.includes(call.voiceId)
        ? Promise.reject(new SpeechEngineError(failure, 404))
        : Promise.resolve(new ReadableStream<Uint8Array>());
    };
    return { asked, engine: { provider: 'x', speak, voices: () => Promise.resolve([]) } };
  };

  it('takes the default voice when the paying account lacks the chosen one', async () => {
    const lacking = engine(['mine']);
    await speakWithVoice(lacking.engine, input, 'default');
    expect(lacking.asked).toEqual(['mine', 'default']);
  });

  it('asks once for anything else', async () => {
    const refused = engine(['mine'], 'quota');
    await expect(speakWithVoice(refused.engine, input, 'default')).rejects.toThrow('quota');
    expect(refused.asked).toEqual(['mine']);
    const gone = engine(['default']);
    await expect(
      speakWithVoice(gone.engine, { ...input, voiceId: 'default' }, 'default'),
    ).rejects.toThrow('voice_not_found');
    expect(gone.asked).toEqual(['default']);
  });
});

describe('checking an ElevenLabs key', () => {
  it('asks for the subscription with the key as its own header', async () => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      Response.json({
        character_count: 100,
        character_limit: 1000,
        next_character_count_reset_unix: 1_800_000_000,
      }),
    );
    const result = await checkProviderKey({
      provider: 'elevenlabs',
      apiKey: KEY,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({
      ok: true,
      quota: { unit: 'characters', limit: 1000, used: 100, remaining: 900 },
    });
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers;
    expect(headers).toMatchObject({ 'xi-api-key': KEY });
    expect(headers).not.toHaveProperty('Authorization');
  });
});
