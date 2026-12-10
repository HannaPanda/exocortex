import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { isPlanRefusal } from './chat-completions-provider';
import { withFallback } from './fallback-provider';
import { OpenRouterProvider } from './openrouter-provider';
import { type AiOpsObserver, type AiProvider, type AiStreamEvent } from './provider';

/**
 * The provider layer tells the deployment what only it sees (issue #385,
 * ADR-111): a model nobody serves, a model the subscription's plan lacks, an
 * answer, and a turn the fallback answered with what it cost.
 */

const logger = createLogger({ name: 'test', level: 'silent' });

function observer() {
  const seen: string[] = [];
  const ops: AiOpsObserver = {
    modelNotCovered: ({ model }) => void seen.push(`notCovered ${model}`),
    modelUnavailable: ({ model }) => void seen.push(`unavailable ${model}`),
    modelAnswered: ({ model }) => void seen.push(`answered ${model}`),
    fellBack: ({ model, fallbackModel, costMicroUsd }) =>
      void seen.push(`fellBack ${model} ${fallbackModel} ${String(costMicroUsd)}`),
  };
  return { ops, seen };
}

function provider(ops: AiOpsObserver): OpenRouterProvider {
  return new OpenRouterProvider({
    apiKey: 'test-key',
    baseUrl: 'https://openrouter.test/api/v1',
    defaultModel: 'test/model',
    logger,
    appUrl: 'https://exocortex.test',
    ops,
  });
}

const request = {
  model: 'test/model',
  messages: [{ role: 'user' as const, content: 'Hallo' }],
  correlationId: 'test',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isPlanRefusal', () => {
  it('reads the subscription refusing a model outside its plan', () => {
    expect(
      isPlanRefusal(403, 'Cline responded with 403: not subscribed to required model plan'),
    ).toBe(true);
    expect(isPlanRefusal(403, 'forbidden')).toBe(false);
    expect(isPlanRefusal(429, 'not subscribed to required model plan')).toBe(false);
  });
});

describe('the provider observer (issue #385)', () => {
  it('reports a model no provider serves', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            '{"error":{"message":"0 endpoints out of 37 requested are available matching your guardrail restrictions and data policy."}}',
            { status: 404 },
          ),
        ),
      ),
    );
    const { ops, seen } = observer();
    await expect(provider(ops).generate(request)).rejects.toThrow();
    expect(seen).toEqual(['unavailable test/model']);
  });

  it('reports a model the plan does not cover', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('{"error":{"message":"not subscribed to required model plan"}}', {
            status: 403,
          }),
        ),
      ),
    );
    const { ops, seen } = observer();
    const events: AiStreamEvent[] = [];
    for await (const event of provider(ops).stream(request)) events.push(event);
    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(seen).toEqual(['notCovered test/model']);
  });

  it('reports an answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            choices: [{ message: { content: 'Hallo zurück' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        ),
      ),
    );
    const { ops, seen } = observer();
    await provider(ops).generate(request);
    expect(seen).toEqual(['answered test/model']);
  });

  it('counts a turn the fallback answered, with what it cost', async () => {
    const usage = {
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: 0,
      provider: 'openrouter',
      model: 'deepseek/deepseek-v4.1-flash',
      providerCostMicroUsd: 4200,
      durationMs: 1,
    };
    const stub = (id: string, events: AiStreamEvent[]): AiProvider => ({
      id,
      capabilities: provider(observer().ops).capabilities,
      generate: () => Promise.reject(new Error('not scripted')),
      async *stream() {
        yield* events;
      },
    });
    const primary = stub('cline', [
      { type: 'start', model: 'cline-pass/x', provider: 'cline' },
      { type: 'error', code: 'ai_provider_unavailable', message: 'empty', status: 502 },
    ]);
    const secondary = stub('openrouter', [
      { type: 'start', model: 'deepseek/deepseek-v4.1-flash', provider: 'openrouter' },
      { type: 'usage', usage },
      { type: 'done', text: 'Hallo', finishReason: 'stop' },
    ]);
    const { ops, seen } = observer();
    const fallback = withFallback(primary, secondary, {
      logger,
      modelFor: () => 'deepseek/deepseek-v4.1-flash',
      ops,
    });
    for await (const event of fallback.stream({ ...request, model: 'cline-pass/x' })) void event;
    expect(seen).toEqual(['fellBack cline-pass/x deepseek/deepseek-v4.1-flash 4200']);
  });
});
