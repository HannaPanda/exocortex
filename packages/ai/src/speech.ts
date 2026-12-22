import { type SpeechVoice } from '@exocortex/contracts';

/**
 * Text to speech (issue #436, ADR-143). ElevenLabs is the one engine; the
 * interface is what any other would have to do. The address is fixed here and
 * nothing is followed, so a key only ever travels to the host that issued it.
 */

export type SpeechFailure =
  /** The key was refused. */
  | 'key_refused'
  /** The key's characters are used up. */
  | 'quota'
  | 'rate_limited'
  | 'voice_not_found'
  | 'failed'
  | 'timed_out';

/** Carries a code and a status; never the provider's words, which may quote the text. */
export class SpeechEngineError extends Error {
  constructor(
    readonly failure: SpeechFailure,
    readonly status: number | null = null,
  ) {
    super(`Text to speech failed (${failure}${status === null ? '' : `, ${String(status)}`})`);
    this.name = 'SpeechEngineError';
  }
}

export interface SpeechEngine {
  readonly provider: string;
  /** MP3, handed on while it is still being made. `signal` ends it. */
  speak(input: {
    text: string;
    voiceId: string;
    model: string;
    signal: AbortSignal;
  }): Promise<ReadableStream<Uint8Array>>;
  voices(): Promise<SpeechVoice[]>;
}

/**
 * Speaks with the voice a person chose, and with the default one when the
 * paying account no longer has it: a voice belongs to an account, and the
 * account that pays can change without the person choosing again.
 */
export async function speakWithVoice(
  engine: SpeechEngine,
  input: Parameters<SpeechEngine['speak']>[0],
  defaultVoiceId: string,
): Promise<ReadableStream<Uint8Array>> {
  try {
    return await engine.speak(input);
  } catch (error: unknown) {
    const gone = error instanceof SpeechEngineError && error.failure === 'voice_not_found';
    if (!gone || input.voiceId === defaultVoiceId) throw error;
    return engine.speak({ ...input, voiceId: defaultVoiceId });
  }
}

const BASE_URL = 'https://api.elevenlabs.io';
/** How long the engine may take to begin, and for one voice list. */
const FIRST_BYTE_TIMEOUT_MS = 20_000;
/** Pages of the voice list, a hundred voices each. */
const MAX_VOICE_PAGES = 5;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** What an ElevenLabs refusal means, from its status and the code in its body. */
export function elevenLabsFailure(status: number, body: unknown): SpeechFailure {
  const detail = field(body, 'detail');
  const codes = [field(detail, 'status'), field(detail, 'code')];
  if (codes.includes('quota_exceeded') || status === 402) return 'quota';
  if (codes.includes('voice_not_found')) return 'voice_not_found';
  // A key limited to speaking may not list voices, and is no worse for it.
  if (codes.includes('missing_permissions')) return 'failed';
  if (status === 401 || status === 403) return 'key_refused';
  if (status === 429) return 'rate_limited';
  return 'failed';
}

const MAX_VOICE_NAME = 80;

export class ElevenLabsEngine implements SpeechEngine {
  readonly provider = 'elevenlabs';

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  /** The answer's headers within the deadline; the body then runs until `signal` ends it. */
  private async call(
    path: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
    signal?: AbortSignal,
  ): Promise<Response> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), FIRST_BYTE_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetchImpl(`${BASE_URL}${path}`, {
        ...init,
        headers: { ...init.headers, 'xi-api-key': this.apiKey },
        redirect: 'error',
        signal: signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]),
      });
    } catch {
      throw new SpeechEngineError(deadline.signal.aborted ? 'timed_out' : 'failed');
    } finally {
      clearTimeout(timer);
    }
    if (response.ok) return response;
    const body: unknown = await response.json().catch(() => null);
    throw new SpeechEngineError(elevenLabsFailure(response.status, body), response.status);
  }

  async speak(input: {
    text: string;
    voiceId: string;
    model: string;
    signal: AbortSignal;
  }): Promise<ReadableStream<Uint8Array>> {
    const response = await this.call(
      `/v1/text-to-speech/${encodeURIComponent(input.voiceId)}/stream?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: input.text, model_id: input.model }),
      },
      input.signal,
    );
    if (response.body === null) throw new SpeechEngineError('failed', response.status);
    return response.body;
  }

  async voices(): Promise<SpeechVoice[]> {
    const voices: SpeechVoice[] = [];
    let next: string | null = null;
    for (let page = 0; page < MAX_VOICE_PAGES; page += 1) {
      const query = next === null ? '' : `&next_page_token=${encodeURIComponent(next)}`;
      const response = await this.call(`/v2/voices?page_size=100${query}`, { method: 'GET' });
      const body: unknown = await response.json().catch(() => null);
      const rows = field(body, 'voices');
      if (!Array.isArray(rows)) throw new SpeechEngineError('failed', response.status);
      for (const row of rows as unknown[]) {
        const id = field(row, 'voice_id');
        const name = field(row, 'name');
        if (typeof id !== 'string' || typeof name !== 'string') continue;
        const language = field(field(row, 'labels'), 'language');
        voices.push({
          id,
          // Anybody may have written it: accounts hold voices of a public library.
          name: name.replace(/\s+/gu, ' ').trim().slice(0, MAX_VOICE_NAME),
          language: typeof language === 'string' ? language : null,
        });
      }
      const token = field(body, 'next_page_token');
      if (field(body, 'has_more') !== true || typeof token !== 'string') break;
      next = token;
    }
    return voices;
  }
}

/** The offline engine for tests and the security lab: its "sound" is the text it was given. */
export class MockSpeechEngine implements SpeechEngine {
  readonly provider = 'mock';

  speak(input: {
    text: string;
    voiceId: string;
    model: string;
  }): Promise<ReadableStream<Uint8Array>> {
    const bytes = new TextEncoder().encode(`MOCK-MP3:${input.voiceId}:${input.text}`);
    return Promise.resolve(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    );
  }

  voices(): Promise<SpeechVoice[]> {
    return Promise.resolve([
      { id: 'mockvoicede1', name: 'Mock Deutsch', language: 'de' },
      { id: 'mockvoiceen1', name: 'Mock English', language: 'en' },
    ]);
  }
}

export function createSpeechEngine(input: { providerId: string; apiKey: string }): SpeechEngine {
  return input.providerId === 'mock' ? new MockSpeechEngine() : new ElevenLabsEngine(input.apiKey);
}
