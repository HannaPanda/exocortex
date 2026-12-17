import { afterEach, describe, expect, it, vi } from 'vitest';

import { AI_MODEL_PROVIDERS } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { type AiStreamEvent } from './provider';
import { equivalentModel, PROVIDER_PRESETS } from './provider-presets';
import { createPresetProvider } from './registry';

const logger = createLogger({ name: 'test', level: 'silent' });

function cline(apiKey = 'cline-key') {
  return createPresetProvider({
    presetId: 'cline',
    apiKey,
    logger,
    appUrl: 'https://exocortex.test',
  });
}

function streamResponse(chunks: readonly unknown[]): Response {
  const payload = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`).join('\n')}\ndata: [DONE]\n`;
  return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function collect(events: AsyncIterable<AiStreamEvent>): Promise<AiStreamEvent[]> {
  const collected: AiStreamEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

const request = {
  model: 'cline-pass/deepseek-v4.1-flash',
  messages: [{ role: 'user', content: 'Sag nur: ok' }],
  correlationId: 'test-correlation',
} as const;

/** Answers every request with `respond()` and keeps what was sent. */
function stubFetch(respond: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

/** The JSON body of the n-th request. */
function sentBody(calls: readonly { init: RequestInit }[], call = 0): Record<string, unknown> {
  return JSON.parse(String(calls[call]?.init.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('provider presets (issue #187)', () => {
  it('only names providers a registry row may name', () => {
    for (const id of Object.keys(PROVIDER_PRESETS)) {
      expect(AI_MODEL_PROVIDERS).toContain(id);
    }
  });

  it('sends a key only to a fixed HTTPS address', () => {
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      expect(new URL(preset.baseUrl).protocol).toBe('https:');
    }
  });

  it('maps every subscription model onto an OpenRouter slug', () => {
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      for (const [slug, equivalent] of Object.entries(preset.openRouterEquivalents)) {
        expect(slug).not.toBe(equivalent);
        expect(equivalent).toMatch(/^[a-z0-9-]+\/[a-z0-9.-]+$/);
      }
    }
  });
});

describe('the Cline preset', () => {
  it('reads an answer out of its envelope', async () => {
    const { calls } = stubFetch(() =>
      Response.json({
        success: true,
        data: {
          model: 'deepseek/deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          usage: {
            prompt_tokens: 35,
            completion_tokens: 2,
            cost: 0.00002625,
            prompt_tokens_details: { cached_tokens: 0 },
          },
        },
      }),
    );

    const result = await cline().generate(request);

    expect(result.text).toBe('ok');
    expect(result.usage).toMatchObject({
      provider: 'cline',
      inputTokens: 35,
      providerCostMicroUsd: 26,
    });
    expect(calls[0]?.url).toBe('https://api.cline.bot/api/v1/chat/completions');
  });

  it("asks for usage the OpenAI way and sends none of OpenRouter's fields", async () => {
    const { calls } = stubFetch(() =>
      streamResponse([
        { choices: [{ delta: { content: 'ok' } }] },
        {
          model: 'deepseek/deepseek-v4.1-flash',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 31_295, completion_tokens: 49, cost: 0.00015 },
        },
      ]),
    );

    await collect(cline().stream({ ...request, routing: { allowedProviderKeys: ['together'] } }));

    const body = sentBody(calls);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body).not.toHaveProperty('usage');
    expect(body).not.toHaveProperty('provider');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers).not.toHaveProperty('HTTP-Referer');
  });

  it('reads the thinking and the cache the way Cline reports them (issue #392)', async () => {
    stubFetch(() =>
      Response.json({
        success: true,
        data: {
          model: 'vmc/cw-deepseek-v41-flash-1017-fallbacks',
          choices: [{ finish_reason: 'stop', message: { content: '0' } }],
          // As Cline answered on 2026-12-13, numbers only: the thinking is a
          // part of completion_tokens, and here it was all of it.
          usage: {
            prompt_tokens: 5_143,
            completion_tokens: 172,
            total_tokens: 5_315,
            cost: 0.00024402,
            market_cost: 0.00024402,
            cache_creation_input_tokens: 0,
            prompt_tokens_details: { cached_tokens: 5_120 },
            completion_tokens_details: { reasoning_tokens: 172, image_tokens: 0 },
          },
        },
      }),
    );

    const result = await cline().generate(request);

    expect(result.usage).toMatchObject({
      inputTokens: 5_143,
      cachedInputTokens: 5_120,
      outputTokens: 172,
      reasoningTokens: 172,
      cacheWriteTokens: 0,
      providerCostMicroUsd: 244,
    });
  });

  it('reads the reasoning figure from the last chunk of a stream', async () => {
    stubFetch(() =>
      streamResponse([
        { choices: [{ delta: { reasoning: 'denkt' } }] },
        { choices: [{ delta: { content: '391' } }] },
        {
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 44,
            completion_tokens: 21,
            cache_creation_input_tokens: 0,
            prompt_tokens_details: { cached_tokens: 0 },
            completion_tokens_details: { reasoning_tokens: 18 },
          },
        },
      ]),
    );

    const events = await collect(cline().stream(request));
    const usage = events.find((event) => event.type === 'usage');

    expect(usage).toMatchObject({ usage: { outputTokens: 21, reasoningTokens: 18 } });
  });

  it('measures the time to the first fragment of a stream', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          { choices: [{ delta: { reasoning: 'denkt' } }] },
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          },
        ]),
      ),
    );

    const events = await collect(cline().stream(request));
    const usage = events.find((event) => event.type === 'usage');

    expect(usage?.type === 'usage' ? usage.usage.firstTokenMs : undefined).toEqual(
      expect.any(Number),
    );
  });

  it('carries the upstream status on a refusal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('quota', { status: 429 })),
    );

    const events = await collect(cline().stream(request));

    expect(events).toContainEqual({
      type: 'error',
      code: 'ai_provider_unavailable',
      message: 'Cline responded with 429: quota',
      status: 429,
    });
  });

  it('refuses to run without its key, naming the variable', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(cline('').generate(request)).rejects.toThrow(/CLINE_API_KEY is empty/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the Synthetic preset (issue #405)', () => {
  function synthetic(apiKey = 'synthetic-test-key') {
    return createPresetProvider({
      presetId: 'synthetic',
      apiKey,
      logger,
      appUrl: 'https://exocortex.test',
    });
  }
  const syntheticRequest = {
    ...request,
    model: 'synthetic/deepseek-v4.1-flash-1214',
  } as const;

  it('sends the model id Synthetic expects to its fixed address, and records the slug', async () => {
    const { calls } = stubFetch(() =>
      // As Synthetic documents an answer: no envelope.
      Response.json({
        model: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
        usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 },
      }),
    );

    const result = await synthetic().generate(syntheticRequest);

    expect(calls[0]?.url).toBe('https://api.synthetic.new/openai/v1/chat/completions');
    expect(sentBody(calls).model).toBe('hf:deepseek-ai/DeepSeek-V4.1-Flash-1214');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer synthetic-test-key');
    expect(result.text).toBe('ok');
    expect(result.usage).toMatchObject({
      provider: 'synthetic',
      model: 'synthetic/deepseek-v4.1-flash-1214',
      inputTokens: 20,
      outputTokens: 3,
      providerCostMicroUsd: null,
    });
  });

  it('asks for a thinking level with reasoning_effort, and sends none for none', async () => {
    const { calls } = stubFetch(() =>
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }),
    );

    await synthetic().generate({ ...syntheticRequest, reasoning: { effort: 'high' } });
    await synthetic().generate({ ...syntheticRequest, reasoning: { effort: 'max' } });
    await synthetic().generate({ ...syntheticRequest, reasoning: { effort: 'none' } });

    expect(sentBody(calls, 0).reasoning_effort).toBe('high');
    expect(sentBody(calls, 1).reasoning_effort).toBe('high');
    expect(sentBody(calls, 2)).not.toHaveProperty('reasoning_effort');
    for (const call of [0, 1, 2]) expect(sentBody(calls, call)).not.toHaveProperty('reasoning');
  });

  it('streams text, tool calls and usage the OpenAI way, with usage asked for', async () => {
    const { calls } = stubFetch(() =>
      streamResponse([
        { choices: [{ delta: { role: 'assistant', content: 'Once' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call-1', function: { name: 'exo_search', arguments: '{"q":' } },
                ],
              },
            },
          ],
        },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] },
        {
          model: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
          choices: [{ delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 20, total_tokens: 120, completion_tokens: 100 },
        },
      ]),
    );

    const events = await collect(
      synthetic().stream({
        ...syntheticRequest,
        tools: [{ name: 'exo_search', description: 'search', parameters: { type: 'object' } }],
      }),
    );

    const body = sentBody(calls);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body).not.toHaveProperty('provider');
    expect(body).not.toHaveProperty('usage');
    expect(events.find((event) => event.type === 'tool_calls')).toMatchObject({
      toolCalls: [{ id: 'call-1', name: 'exo_search', argumentsJson: '{"q":"x"}' }],
    });
    expect(events.find((event) => event.type === 'usage')).toMatchObject({
      usage: { provider: 'synthetic', inputTokens: 20, outputTokens: 100 },
    });
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Once', finishReason: 'tool_calls' });
  });

  it('passes a refusal on with its status, so a personal fallback can step in', async () => {
    stubFetch(() => new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 }));

    const events = await collect(synthetic().stream(syntheticRequest));

    expect(events.find((event) => event.type === 'error')).toMatchObject({ status: 429 });
  });

  it('refuses without a key rather than calling anybody', async () => {
    const { fetchMock } = stubFetch(() => Response.json({}));
    await expect(synthetic('').generate(syntheticRequest)).rejects.toThrow(/Synthetic/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('equivalent models across providers (issue #406)', () => {
  it('keeps the model on the same provider and pivots through OpenRouter otherwise', () => {
    const model = 'synthetic/deepseek-v4.1-flash-1017';
    expect(equivalentModel({ model, fromProvider: 'synthetic', toProvider: 'synthetic' })).toBe(
      model,
    );
    expect(equivalentModel({ model, fromProvider: 'synthetic', toProvider: 'openrouter' })).toBe(
      'deepseek/deepseek-v4.1-flash-1017',
    );
    expect(equivalentModel({ model, fromProvider: 'synthetic', toProvider: 'cline' })).toBe(
      'cline-pass/deepseek-v4.1-flash-1017',
    );
    expect(
      equivalentModel({
        model: 'deepseek/deepseek-v4.1-flash-1017',
        fromProvider: 'openrouter',
        toProvider: 'synthetic',
      }),
    ).toBe(model);
  });

  it('answers null where a provider serves no equivalent', () => {
    expect(
      equivalentModel({
        model: 'qwen/qwen3.7-flash',
        fromProvider: 'openrouter',
        toProvider: 'synthetic',
      }),
    ).toBeNull();
  });
});
