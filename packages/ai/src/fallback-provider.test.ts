import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { isFallbackStatus, withFallback, withFallbackChain } from './fallback-provider';
import {
  type AiGenerateRequest,
  type AiGenerateResult,
  type AiProvider,
  AiProviderError,
  type AiStreamEvent,
} from './provider';

const logger = createLogger({ name: 'test', level: 'silent' });

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  cachedInputTokens: 0,
  provider: 'openrouter',
  model: 'deepseek/deepseek-v4.1-flash',
  providerCostMicroUsd: 1,
  durationMs: 1,
};

/** A provider that streams the given events and records what it was asked. */
function scripted(
  id: string,
  events: readonly AiStreamEvent[],
  generate?: (request: AiGenerateRequest) => Promise<AiGenerateResult>,
) {
  const requests: AiGenerateRequest[] = [];
  const provider: AiProvider = {
    id,
    capabilities: {
      textGeneration: true,
      vision: false,
      toolCalling: true,
      structuredOutput: true,
      streaming: true,
      contextWindowTokens: 1000,
      usageReporting: true,
      costReporting: true,
      models: [],
      reasoningControl: false,
    },
    async generate(request) {
      requests.push(request);
      if (generate === undefined) throw new Error('not scripted');
      return generate(request);
    },
    async *stream(request) {
      requests.push(request);
      yield* events;
    },
  };
  return { provider, requests };
}

async function collect(events: AsyncIterable<AiStreamEvent>): Promise<AiStreamEvent[]> {
  const collected: AiStreamEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

const request: AiGenerateRequest = {
  model: 'cline-pass/deepseek-v4.1-flash',
  messages: [{ role: 'user', content: 'Hallo' }],
  correlationId: 'test',
  routing: { allowedProviderKeys: ['deepseek'] },
};

const answer: AiStreamEvent[] = [
  { type: 'start', model: 'deepseek/deepseek-v4.1-flash', provider: 'openrouter' },
  { type: 'delta', text: 'Hallo zurück', sequence: 1 },
  { type: 'done', text: 'Hallo zurück', finishReason: 'stop' },
];

const modelFor = (model: string | undefined): string | null =>
  model === 'cline-pass/deepseek-v4.1-flash' ? 'deepseek/deepseek-v4.1-flash' : null;

describe('isFallbackStatus', () => {
  it('takes "not now" and leaves "wrong" alone', () => {
    expect([402, 408, 429, 500, 503].map(isFallbackStatus)).toEqual([true, true, true, true, true]);
    expect([400, 401, 403, 404].map(isFallbackStatus)).toEqual([false, false, false, false]);
    expect(isFallbackStatus(undefined)).toBe(false);
  });
});

describe('withFallback (issue #187)', () => {
  it('hands a turn refused before answering to the equivalent model', async () => {
    const primary = scripted('cline', [
      { type: 'start', model: request.model!, provider: 'cline' },
      {
        type: 'error',
        code: 'ai_provider_unavailable',
        message: 'Cline responded with 429',
        status: 429,
      },
    ]);
    const secondary = scripted('openrouter', answer);

    const events = await collect(
      withFallback(primary.provider, secondary.provider, { logger, modelFor }).stream(request),
    );

    expect(events).toEqual(answer);
    expect(secondary.requests[0]?.model).toBe('deepseek/deepseek-v4.1-flash');
    // The primary's plan describes the primary's endpoints.
    expect(secondary.requests[0]?.routing).toBeUndefined();
  });

  it('keeps a refusal about the request or the key a failure', async () => {
    const refusal: AiStreamEvent[] = [
      { type: 'start', model: request.model!, provider: 'cline' },
      {
        type: 'error',
        code: 'ai_provider_unavailable',
        message: 'Cline responded with 401',
        status: 401,
      },
    ];
    const secondary = scripted('openrouter', answer);

    const events = await collect(
      withFallback(scripted('cline', refusal).provider, secondary.provider, {
        logger,
        modelFor,
      }).stream(request),
    );

    expect(events).toEqual(refusal);
    expect(secondary.requests).toHaveLength(0);
  });

  it('never replays a turn that has started answering', async () => {
    const halfway: AiStreamEvent[] = [
      { type: 'start', model: request.model!, provider: 'cline' },
      { type: 'delta', text: 'Hal', sequence: 1 },
      { type: 'error', code: 'ai_provider_unavailable', message: 'gone', status: 502 },
    ];
    const secondary = scripted('openrouter', answer);

    const events = await collect(
      withFallback(scripted('cline', halfway).provider, secondary.provider, {
        logger,
        modelFor,
      }).stream(request),
    );

    expect(events).toEqual(halfway);
    expect(secondary.requests).toHaveLength(0);
  });

  it('fails as before for a model with no equivalent', async () => {
    const refusal: AiStreamEvent[] = [
      { type: 'error', code: 'ai_provider_unavailable', message: 'quota', status: 429 },
    ];
    const secondary = scripted('openrouter', answer);

    const events = await collect(
      withFallback(scripted('cline', refusal).provider, secondary.provider, {
        logger,
        modelFor,
      }).stream({ ...request, model: 'cline-pass/something-else' }),
    );

    expect(events).toEqual(refusal);
    expect(secondary.requests).toHaveLength(0);
  });

  it('falls back when the request never reached the upstream', async () => {
    const unreachable: AiProvider = {
      ...scripted('cline', []).provider,
      // Fails before its first event, like a fetch that never got an answer.
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async (): Promise<IteratorResult<AiStreamEvent>> => {
            throw new TypeError('fetch failed');
          },
        }),
      }),
    };
    const secondary = scripted('openrouter', answer);

    const events = await collect(
      withFallback(unreachable, secondary.provider, { logger, modelFor }).stream(request),
    );

    expect(events).toEqual(answer);
  });

  /** A provider that opens its stream and then says nothing until it is aborted. */
  function silent(id: string) {
    const primary = scripted(id, []);
    let aborted = false;
    primary.provider.stream = async function* (request) {
      primary.requests.push(request);
      yield { type: 'start', model: 'm', provider: id };
      await new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    };
    return { ...primary, wasAborted: () => aborted };
  }

  it('hands on a turn the provider stays silent on, and ends the silent request', async () => {
    const primary = silent('cline');
    const secondary = scripted('openrouter', [
      { type: 'delta', text: 'hi', sequence: 0 },
      { type: 'done', text: 'hi', finishReason: 'stop' },
    ]);
    const fellBack = vi.fn();
    const provider = withFallback(primary.provider, secondary.provider, {
      logger,
      modelFor: () => 'other',
      firstEventTimeoutMs: 20,
      onFellBack: fellBack,
    });
    const events = await collect(provider.stream({ messages: [], model: 'm', correlationId: 'c' }));
    expect(events.map((event) => event.type)).toEqual(['delta', 'done']);
    expect(primary.wasAborted()).toBe(true);
    expect(secondary.requests[0]?.signal).toBeUndefined();
    expect(fellBack).toHaveBeenCalledWith({ status: null, model: 'm', fallbackModel: 'other' });
  });

  it('leaves a turn with a provider that is writing a long tool call', async () => {
    const primary = scripted('cline', []);
    primary.provider.stream = async function* () {
      yield { type: 'start', model: 'm', provider: 'cline' };
      yield { type: 'tool_call_started' };
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield { type: 'tool_calls', toolCalls: [{ id: '1', name: 'write', argumentsJson: '{}' }] };
      yield { type: 'done', text: '', finishReason: 'tool_calls' };
    };
    const secondary = scripted('openrouter', answer);
    const provider = withFallback(primary.provider, secondary.provider, {
      logger,
      modelFor: () => 'other',
      firstEventTimeoutMs: 20,
    });
    const events = await collect(provider.stream({ messages: [], model: 'm', correlationId: 'c' }));
    expect(events.map((event) => event.type)).toEqual([
      'start',
      'tool_call_started',
      'tool_calls',
      'done',
    ]);
    expect(secondary.requests).toHaveLength(0);
  });

  it('keeps waiting for a silent provider nobody can stand in for', async () => {
    const primary = scripted('cline', []);
    primary.provider.stream = async function* () {
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield { type: 'delta', text: 'late', sequence: 0 };
    };
    const secondary = scripted('openrouter', []);
    const provider = withFallback(primary.provider, secondary.provider, {
      logger,
      modelFor: () => null,
      firstEventTimeoutMs: 10,
    });
    const events = await collect(provider.stream({ messages: [], model: 'm', correlationId: 'c' }));
    expect(events).toEqual([{ type: 'delta', text: 'late', sequence: 0 }]);
    expect(secondary.requests).toHaveLength(0);
  });

  it('does not fall back from a cancelled run', async () => {
    const controller = new AbortController();
    controller.abort();
    const refusal: AiStreamEvent[] = [
      { type: 'error', code: 'ai_provider_unavailable', message: 'quota', status: 429 },
    ];
    const secondary = scripted('openrouter', answer);

    await collect(
      withFallback(scripted('cline', refusal).provider, secondary.provider, {
        logger,
        modelFor,
      }).stream({ ...request, signal: controller.signal }),
    );

    expect(secondary.requests).toHaveLength(0);
  });

  it('falls back from a refused generate call', async () => {
    const primary = scripted('cline', [], async () => {
      throw new AiProviderError('ai_provider_unavailable', 'quota', { status: 402 });
    });
    const result: AiGenerateResult = {
      text: 'ok',
      finishReason: 'stop',
      usage,
      toolCalls: [],
    };
    const generate = vi.fn(async () => result);
    const secondary = scripted('openrouter', [], generate);

    const answered = await withFallback(primary.provider, secondary.provider, {
      logger,
      modelFor,
    }).generate(request);

    expect(answered).toBe(result);
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'deepseek/deepseek-v4.1-flash' }),
    );
  });
});

describe("withFallbackChain: a person's own order (issue #406)", () => {
  const refused = (provider: string, status: number): AiStreamEvent[] => [
    { type: 'start', model: 'm', provider },
    { type: 'error', code: 'ai_provider_unavailable', message: `${provider} said no`, status },
  ];
  const syntheticModel = 'synthetic/deepseek-v4.1-flash-1214';

  it('asks the next connection in order after a refusal before the answer, and says so', async () => {
    const primary = scripted('synthetic', refused('synthetic', 429));
    const second = scripted('openrouter', refused('openrouter', 503));
    const third = scripted('cline', answer);
    const switched: { step: string; status: number | null; model: string }[] = [];

    const chain = withFallbackChain(
      primary.provider,
      syntheticModel,
      [
        {
          provider: second.provider,
          model: 'deepseek/deepseek-v4.1-flash',
          onFellBack: (event) =>
            switched.push({ step: 'second', status: event.status, model: event.fallbackModel }),
        },
        {
          provider: third.provider,
          model: 'cline-pass/deepseek-v4.1-flash',
          onFellBack: (event) =>
            switched.push({ step: 'third', status: event.status, model: event.fallbackModel }),
        },
      ],
      { logger },
    );
    const events = await collect(chain.stream({ ...request, model: syntheticModel }));

    expect(events).toEqual(answer);
    expect(second.requests[0]?.model).toBe('deepseek/deepseek-v4.1-flash');
    expect(third.requests[0]?.model).toBe('cline-pass/deepseek-v4.1-flash');
    expect(switched).toEqual([
      { step: 'second', status: 429, model: 'deepseek/deepseek-v4.1-flash' },
      { step: 'third', status: 503, model: 'cline-pass/deepseek-v4.1-flash' },
    ]);
  });

  it('never switches after a fragment has streamed', async () => {
    const primary = scripted('synthetic', [
      { type: 'start', model: syntheticModel, provider: 'synthetic' },
      { type: 'delta', text: 'Hal', sequence: 1 },
      { type: 'error', code: 'ai_provider_unavailable', message: 'gone', status: 502 },
    ]);
    const second = scripted('openrouter', answer);
    const onFellBack = vi.fn();

    const events = await collect(
      withFallbackChain(
        primary.provider,
        syntheticModel,
        [{ provider: second.provider, model: 'deepseek/deepseek-v4.1-flash', onFellBack }],
        { logger },
      ).stream({ ...request, model: syntheticModel }),
    );

    expect(events.at(-1)).toMatchObject({ type: 'error', status: 502 });
    expect(second.requests).toHaveLength(0);
    expect(onFellBack).not.toHaveBeenCalled();
  });

  it('does not switch for a refused key, and ends with the refusal when nobody is ordered', async () => {
    const keyRefused = scripted('synthetic', refused('synthetic', 401));
    const second = scripted('openrouter', answer);
    const events = await collect(
      withFallbackChain(
        keyRefused.provider,
        syntheticModel,
        [{ provider: second.provider, model: 'deepseek/deepseek-v4.1-flash' }],
        { logger },
      ).stream({ ...request, model: syntheticModel }),
    );
    expect(events.at(-1)).toMatchObject({ type: 'error', status: 401 });
    expect(second.requests).toHaveLength(0);

    const alone = scripted('synthetic', refused('synthetic', 429));
    const unordered = withFallbackChain(alone.provider, syntheticModel, [], { logger });
    expect(unordered).toBe(alone.provider);
  });

  it('reroutes only the run’s own model, never a request for another one', async () => {
    const primary = scripted('synthetic', refused('synthetic', 429));
    const second = scripted('openrouter', answer);
    const events = await collect(
      withFallbackChain(
        primary.provider,
        syntheticModel,
        [{ provider: second.provider, model: 'deepseek/deepseek-v4.1-flash' }],
        { logger },
      ).stream({ ...request, model: 'some/summary-model' }),
    );
    expect(events.at(-1)).toMatchObject({ type: 'error', status: 429 });
    expect(second.requests).toHaveLength(0);
  });
});
