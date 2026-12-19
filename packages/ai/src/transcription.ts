import { type AiUsage, type AudioFormat, type ProviderRouting } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { providerErrorDetail, redactKey } from './chat-completions-provider';
import { AiProviderError } from './provider';

/**
 * Speech to text (issue #211, ADR-136).
 *
 * Outside `AiProvider`, like `ImageGenerator`: a chat provider speaks text,
 * and turning audio into text is one call with one answer. The interface is
 * cut at what any engine can do with a voice message: bytes and their format
 * in, words and what they cost out. OpenRouter's speech-to-text route is the
 * one engine today; a local Whisper service would be a second implementation
 * of `Transcriber` and a provider of its own in the resolver, and nothing
 * else would change.
 */

export interface TranscribeInput {
  audio: Uint8Array;
  format: AudioFormat;
  /** The speech-to-text model, as the engine names it. */
  model: string;
  /** OpenRouter's provider preferences for this call (ADR-063); ignored by an engine without routing. */
  routing?: ProviderRouting;
  timeoutMs?: number;
  correlationId: string;
}

export interface TranscriptionOutput {
  /** The words heard, trimmed. Empty when the model heard none. */
  text: string;
  /** The audio's length as the provider measured it, when it said. */
  seconds: number | null;
  usage: AiUsage;
}

export interface Transcriber {
  /** Who is paid: `openrouter`, or `mock`, which costs nothing. */
  readonly provider: string;
  transcribe(input: TranscribeInput): Promise<TranscriptionOutput>;
}

/** The engine timed out; a code of its own, because it is the person's answer, not a fault. */
export class AiTranscriptionTimeoutError extends AiProviderError {
  constructor() {
    super('ai_timeout', 'The speech-to-text call did not answer in time');
    this.name = 'AiTranscriptionTimeoutError';
  }
}

/**
 * OpenRouter's name for a container. An MP4 (Safari's recorder, Telegram's
 * round video) is the container M4A is, which is what the route calls it.
 */
export function openRouterAudioFormat(format: AudioFormat): string {
  return format === 'mp4' ? 'm4a' : format;
}

interface OpenRouterTranscriptionBody {
  text?: unknown;
  duration?: unknown;
  usage?: {
    seconds?: unknown;
    input_tokens?: unknown;
    output_tokens?: unknown;
    total_tokens?: unknown;
    cost?: unknown;
  };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

/** What one answer cost and measured, read from its `usage`, numbers only. */
export function transcriptionUsage(input: {
  body: OpenRouterTranscriptionBody;
  model: string;
  durationMs: number;
  servedBy: string | null;
}): { usage: AiUsage; seconds: number | null } {
  const usage = input.body.usage ?? {};
  const cost = typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null;
  const secondsRaw = usage.seconds ?? input.body.duration;
  const seconds =
    typeof secondsRaw === 'number' && Number.isFinite(secondsRaw) && secondsRaw >= 0
      ? secondsRaw
      : null;
  return {
    seconds,
    usage: {
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cachedInputTokens: 0,
      provider: 'openrouter',
      servedBy: input.servedBy,
      model: input.model,
      providerCostMicroUsd: cost === null ? null : Math.max(0, Math.round(cost * 1_000_000)),
      durationMs: input.durationMs,
    },
  };
}

/**
 * OpenRouter's speech-to-text route (`POST /audio/transcriptions`), with the
 * audio as `input_audio` in a JSON body, never a URL: the bytes go to the
 * provider and nowhere else. The provider preferences travel as `provider`,
 * so `data_collection` and `zdr` hold for this call as they are configured.
 */
export class OpenRouterTranscriber implements Transcriber {
  readonly provider = 'openrouter';

  constructor(
    private readonly options: {
      apiKey: string;
      baseUrl: string;
      appUrl: string;
      logger: Logger;
    },
  ) {}

  async transcribe(input: TranscribeInput): Promise<TranscriptionOutput> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? 120_000);
    const startedAt = Date.now();
    try {
      const body: Record<string, unknown> = {
        model: input.model,
        input_audio: {
          data: Buffer.from(input.audio).toString('base64'),
          format: openRouterAudioFormat(input.format),
        },
        response_format: 'json',
      };
      if (input.routing !== undefined && Object.keys(input.routing).length > 0) {
        body['provider'] = input.routing;
      }
      let response: Response;
      try {
        response = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.options.apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': this.options.appUrl,
            'X-Title': 'eXocortex',
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw new AiTranscriptionTimeoutError();
        throw new AiProviderError('ai_provider_unavailable', 'The speech-to-text call failed', {
          cause: error,
        });
      }
      const text = await response.text();
      if (!response.ok) {
        const detail = redactKey(providerErrorDetail(text), this.options.apiKey).slice(0, 300);
        this.options.logger.warn('Speech-to-text call refused', {
          status: response.status,
          detail,
          correlationId: input.correlationId,
        });
        throw new AiProviderError(
          'ai_provider_unavailable',
          `Speech to text answered ${response.status}: ${detail}`,
          { status: response.status },
        );
      }
      let parsed: OpenRouterTranscriptionBody;
      try {
        parsed = JSON.parse(text) as OpenRouterTranscriptionBody;
      } catch {
        throw new AiProviderError('ai_provider_unavailable', 'Speech to text answered no JSON');
      }
      const { usage, seconds } = transcriptionUsage({
        body: parsed,
        model: input.model,
        durationMs: Date.now() - startedAt,
        servedBy: response.headers.get('x-openrouter-provider'),
      });
      const words = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      return { text: words, seconds, usage };
    } finally {
      clearTimeout(timeout);
    }
  }
}

/** Marks the words a lab or a test hides in a fake voice message. */
export const MOCK_SPEECH_MARKER = 'MOCK-SPEECH:';

/**
 * The offline engine for tests and the security lab: it pays nobody and
 * "hears" the words that follow `MOCK_SPEECH_MARKER` in the bytes, up to the
 * end of the line, so a test decides what was said without a model.
 */
export class MockTranscriber implements Transcriber {
  readonly provider = 'mock';

  transcribe(input: TranscribeInput): Promise<TranscriptionOutput> {
    const raw = Buffer.from(input.audio).toString('latin1');
    const at = raw.indexOf(MOCK_SPEECH_MARKER);
    const heard =
      at === -1
        ? ''
        : Buffer.from(raw.slice(at + MOCK_SPEECH_MARKER.length).split(/[\n\0]/)[0] ?? '', 'latin1')
            .toString('utf8')
            .trim();
    return Promise.resolve({
      text: heard,
      seconds: null,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        provider: 'mock',
        model: input.model,
        providerCostMicroUsd: 0,
        durationMs: 0,
      },
    });
  }
}

/** The engine for one call, paid with `apiKey`; the mock provider gets the offline engine. */
export function createTranscriber(options: {
  providerId: string;
  apiKey: string;
  baseUrl: string;
  appUrl: string;
  logger: Logger;
}): Transcriber {
  if (options.providerId === 'mock') return new MockTranscriber();
  return new OpenRouterTranscriber(options);
}
