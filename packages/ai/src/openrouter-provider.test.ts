import { afterEach, describe, expect, it, vi } from 'vitest';

import { type ProviderRouting } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { OpenRouterProvider } from './openrouter-provider';
import { type AiStreamEvent } from './provider';

const logger = createLogger({ name: 'test', level: 'silent' });

function provider(
  providerRoutingFor?: (model: string) => Promise<ProviderRouting>,
): OpenRouterProvider {
  return new OpenRouterProvider({
    apiKey: 'test-key',
    baseUrl: 'https://openrouter.test/api/v1',
    defaultModel: 'test/model',
    logger,
    appUrl: 'https://exocortex.test',
    ...(providerRoutingFor === undefined ? {} : { providerRoutingFor }),
  });
}

/**
 * Builds a streaming response out of the chunks a caller wants delivered.
 *
 * The fragments are deliberately not aligned with line boundaries: OpenRouter
 * splits its `data:` lines wherever the socket happens to flush, and the reader
 * has to reassemble them. A test that hands over one whole line per read would
 * never exercise that.
 */
function streamResponse(chunks: readonly unknown[], splitEvery = 17): Response {
  const payload = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`).join('\n')}\ndata: [DONE]\n`;
  const bytes = new TextEncoder().encode(payload);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += splitEvery) {
        controller.enqueue(bytes.slice(offset, offset + splitEvery));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function collect(events: AsyncIterable<AiStreamEvent>): Promise<AiStreamEvent[]> {
  const collected: AiStreamEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

const request = {
  messages: [{ role: 'user', content: 'Wie spät ist es?' }],
  correlationId: 'test-correlation',
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenRouterProvider.stream', () => {
  it('reassembles a tool call that arrives in fragments', async () => {
    // The first chunk for an index carries id and name, later chunks only
    // append to the arguments. Anything that overwrites instead of appending
    // produces valid-looking JSON that is missing its middle.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_1', function: { name: 'exo_search', arguments: '{"q"' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"Term' } }] } }],
          },
          {
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ine"}' } }] } }],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));

    expect(events).toContainEqual({
      type: 'tool_calls',
      toolCalls: [{ id: 'call_1', name: 'exo_search', argumentsJson: '{"q":"Termine"}' }],
    });
    // Said once, at the first fragment, so a long call is not taken for silence.
    expect(events.filter((event) => event.type === 'tool_call_started')).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: 'done', text: '', finishReason: 'tool_calls' });
  });

  it('keeps two parallel tool calls apart and orders them by index', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 1, id: 'call_b', function: { name: 'second', arguments: '{"b"' } },
                    { index: 0, id: 'call_a', function: { name: 'first', arguments: '{"a"' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: ':1}' } },
                    { index: 1, function: { arguments: ':2}' } },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));
    const toolCalls = events.find((event) => event.type === 'tool_calls');

    expect(toolCalls).toEqual({
      type: 'tool_calls',
      toolCalls: [
        { id: 'call_a', name: 'first', argumentsJson: '{"a":1}' },
        { id: 'call_b', name: 'second', argumentsJson: '{"b":2}' },
      ],
    });
  });

  it('streams text deltas with a rising sequence and keeps reasoning out of the answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          { choices: [{ delta: { reasoning: 'Ich überlege kurz.' } }] },
          { choices: [{ delta: { content: 'Es ist ' } }] },
          { choices: [{ delta: { content: 'sechs.' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));

    expect(events).toContainEqual({ type: 'reasoning', text: 'Ich überlege kurz.' });
    expect(events.filter((event) => event.type === 'delta')).toEqual([
      { type: 'delta', text: 'Es ist ', sequence: 1 },
      { type: 'delta', text: 'sechs.', sequence: 2 },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done', text: 'Es ist sechs.', finishReason: 'stop' });
  });

  it('skips a malformed chunk instead of failing the whole stream', async () => {
    const payload = [
      'data: {"choices":[{"delta":{"content":"vor"}}]}',
      'data: {nope',
      'data: {"choices":[{"delta":{"content":"nach"},"finish_reason":"stop"}]}',
      'data: [DONE]',
      '',
    ].join('\n');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(payload, { status: 200 })),
    );

    const events = await collect(provider().stream(request));

    expect(events.at(-1)).toEqual({ type: 'done', text: 'vornach', finishReason: 'stop' });
  });

  it('reports a stream that ends without a finish reason as interrupted', async () => {
    // What Cline Pass did on 2026-10-13: a few seconds of thinking, then the
    // connection closed. Taken for a clean `stop`, the run completed with an
    // empty answer and nobody saw why.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          { choices: [{ delta: { reasoning: 'Ich prüfe' }, finish_reason: null }] },
          { choices: [{ delta: { reasoning: ' noch kurz.' }, finish_reason: null }] },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));

    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(events.at(-1)).toEqual({
      type: 'error',
      code: 'ai_stream_interrupted',
      message: 'OpenRouter closed the stream before the answer was finished',
    });
  });

  it('never executes a tool call the interrupted stream left half-assembled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      function: { name: 'exo_page_write', arguments: '{"' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));

    expect(events.some((event) => event.type === 'tool_calls')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'ai_stream_interrupted' });
  });

  it('names the upstream provider that served the turn (issue #145)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          { provider: 'DeepInfra', choices: [{ delta: { content: 'Hallo' } }] },
          {
            provider: 'DeepInfra',
            model: 'test/model',
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0001 },
          },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));
    const usage = events.find((event) => event.type === 'usage');

    expect(usage).toMatchObject({ usage: { servedBy: 'DeepInfra', inputTokens: 10 } });
  });

  it('reports the thinking as a part of the output, never on top of it (issue #392)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          { choices: [{ delta: { reasoning: 'rechnet' } }] },
          { choices: [{ delta: { content: '391' } }] },
          {
            provider: 'Wafer',
            choices: [{ delta: {}, finish_reason: 'stop' }],
            // As OpenRouter answered on 2026-12-13, numbers only.
            usage: {
              prompt_tokens: 44,
              completion_tokens: 20,
              total_tokens: 64,
              cost: 0.000011584,
              prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              completion_tokens_details: { reasoning_tokens: 18, image_tokens: 0 },
            },
          },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));
    const usage = events.find((event) => event.type === 'usage');

    expect(usage).toMatchObject({
      usage: { inputTokens: 44, outputTokens: 20, reasoningTokens: 18, cacheWriteTokens: 0 },
    });
    // The thinking reached the stream as its own event, and no figure holds its text.
    expect(JSON.stringify(usage)).not.toContain('rechnet');
  });

  it('leaves the reasoning figure unknown when the answer names none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          {
            choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          },
        ]),
      ),
    );

    const events = await collect(provider().stream(request));
    const usage = events.find((event) => event.type === 'usage');

    expect(usage).toMatchObject({ usage: { outputTokens: 2, reasoningTokens: null } });
  });

  it('reads the reasoning figure of an answer that was not streamed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          model: 'test/model',
          choices: [{ finish_reason: 'stop', message: { content: '391', reasoning: 'rechnet' } }],
          usage: {
            prompt_tokens: 44,
            completion_tokens: 20,
            prompt_tokens_details: { cached_tokens: 0 },
            completion_tokens_details: { reasoning_tokens: 17 },
          },
        }),
      ),
    );

    const result = await provider().generate(request);

    expect(result.text).toBe('391');
    expect(result.usage).toMatchObject({ outputTokens: 20, reasoningTokens: 17 });
  });

  it('reports an unavailable provider as an error event rather than throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 502 })),
    );

    const events = await collect(provider().stream(request));

    expect(events).toContainEqual({
      type: 'error',
      code: 'ai_provider_unavailable',
      message: 'OpenRouter responded with 502: nope',
      // The status is what lets a fallback tell "not now" from "wrong" (issue #187).
      status: 502,
    });
  });

  it("keeps the provider's reason for a streamed refusal (issue #214)", async () => {
    const body = JSON.stringify({
      error: {
        code: 400,
        message: 'Reasoning is mandatory for this endpoint and cannot be disabled.',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 400 })),
    );

    const events = await collect(provider().stream(request));

    expect(events).toContainEqual({
      type: 'error',
      code: 'ai_provider_unavailable',
      message:
        'OpenRouter responded with 400: Reasoning is mandatory for this endpoint and cannot be disabled.',
      status: 400,
    });
  });

  it('keeps a refused key out of the error it reports (issue #225)', async () => {
    const key = 'sk-or-v1-0123456789abcdef0123456789abcdef';
    const body = JSON.stringify({
      error: { code: 401, message: `Incorrect API key provided: ${key} (also sk-or-v1-****cdef)` },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 401 })),
    );
    const refusing = new OpenRouterProvider({
      apiKey: key,
      baseUrl: 'https://openrouter.test/api/v1',
      defaultModel: 'test/model',
      logger,
      appUrl: 'https://exocortex.test',
    });

    const events = await collect(refusing.stream(request));

    // 401 is about the key, not the routing: no fallback reads it as "not now".
    expect(events).toContainEqual({
      type: 'error',
      code: 'ai_provider_unavailable',
      message: 'OpenRouter responded with 401: Incorrect API key provided: [key] (also [key])',
      status: 401,
    });
  });
});

/**
 * Provider routing (issue #68, ADR-032).
 *
 * The adapter is the only place that knows OpenRouter's wire format for this:
 * callers hand over technical requirements, never a `provider` object.
 */
describe('OpenRouterProvider provider routing', () => {
  function captureBody(): { body: () => Record<string, unknown> } {
    let sent = '';
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        sent = String(init.body);
        return Promise.resolve(
          streamResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]),
        );
      }),
    );
    return { body: () => JSON.parse(sent) as Record<string, unknown> };
  }

  it('asks for the planned providers and keeps failover between them', async () => {
    const captured = captureBody();

    await collect(
      provider().stream({
        ...request,
        routing: { allowedProviderKeys: ['together', 'cloudflare'] },
      }),
    );

    expect(captured.body().provider).toEqual({
      only: ['together', 'cloudflare'],
      allow_fallbacks: true,
    });
  });

  /**
   * Leaving `none` out means the model's own default: DeepSeek V4.1 Flash then
   * spent 2343 reasoning tokens on a question the thinking level "aus" was meant
   * to answer without any (measured 2026-10-14, issue #195).
   */
  it('sends a thinking level of none instead of leaving it to the model', async () => {
    const captured = captureBody();

    await collect(provider().stream({ ...request, reasoning: { effort: 'none' } }));
    expect(captured.body().reasoning).toEqual({ effort: 'none' });
  });

  it('sends no reasoning field when the caller names no level', async () => {
    const captured = captureBody();

    await collect(provider().stream(request));
    expect(captured.body()).not.toHaveProperty('reasoning');
  });

  it('adds no sort or order of its own when nothing is configured', async () => {
    const captured = captureBody();

    await collect(
      provider().stream({ ...request, routing: { allowedProviderKeys: ['together'] } }),
    );

    const body = captured.body();
    expect(body).not.toHaveProperty('provider.sort');
    expect(body).not.toHaveProperty('provider.order');
    expect(Object.keys(body.provider as object)).toEqual(['only', 'allow_fallbacks']);
  });

  it('sends no provider preference for a model without a snapshot', async () => {
    const captured = captureBody();

    await collect(provider().stream({ ...request, routing: { allowedProviderKeys: [] } }));

    expect(captured.body()).not.toHaveProperty('provider');
  });

  it('tells a refused allowlist apart from an outage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('{"error":{"message":"No allowed providers are available"}}', {
            status: 404,
          }),
        ),
      ),
    );

    const events = await collect(
      provider().stream({ ...request, routing: { allowedProviderKeys: ['gone'] } }),
    );

    // The stream always announces itself first; the refusal is the event after.
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'ai_no_eligible_provider' }),
    );
  });

  it('reads a refusal by the account behind the key as a routing refusal, allowlist or not', async () => {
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

    const events = await collect(
      provider().stream({ ...request, routing: { allowedProviderKeys: [] } }),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        code: 'ai_no_eligible_provider',
        message: expect.stringContaining('guardrail restrictions'),
      }),
    );
  });

  it('sends the configured preferences verbatim to a model without a plan', async () => {
    const captured = captureBody();
    const asked: string[] = [];

    await collect(
      provider(async (model) => {
        asked.push(model);
        return { sort: 'throughput', ignore: ['relace'], max_price: { completion: 2 } };
      }).stream(request),
    );

    expect(asked).toEqual(['test/model']);
    expect(captured.body().provider).toEqual({
      sort: 'throughput',
      ignore: ['relace'],
      max_price: { completion: 2 },
    });
  });

  it('lets the plan replace a configured allowlist and keeps failover on', async () => {
    const captured = captureBody();

    await collect(
      provider(async () => ({ sort: 'latency', only: ['together', 'cloudflare'] })).stream({
        ...request,
        routing: { allowedProviderKeys: ['together'] },
      }),
    );

    expect(captured.body().provider).toEqual({
      sort: 'latency',
      only: ['together'],
      allow_fallbacks: true,
    });
  });

  it('keeps a configured refusal of fallbacks', async () => {
    const captured = captureBody();

    await collect(
      provider(async () => ({ allow_fallbacks: false })).stream({
        ...request,
        routing: { allowedProviderKeys: ['together'] },
      }),
    );

    expect(captured.body().provider).toEqual({ only: ['together'], allow_fallbacks: false });
  });

  it("lays a profile's keys over the configured ones, key by key (issue #143)", async () => {
    const captured = captureBody();

    await collect(
      provider(async () => ({ sort: 'throughput', ignore: ['relace'] })).stream({
        ...request,
        routing: { preferences: { sort: 'price', ignore: null, data_collection: 'deny' } },
      }),
    );

    expect(captured.body().provider).toEqual({ sort: 'price', data_collection: 'deny' });
  });

  it('sends the request without preferences when they cannot be read', async () => {
    const captured = captureBody();

    const events = await collect(
      provider(() => Promise.reject(new Error('settings unavailable'))).stream(request),
    );

    expect(captured.body()).not.toHaveProperty('provider');
    expect(events).toContainEqual(expect.objectContaining({ type: 'done', text: 'ok' }));
  });
});

/** Pictures as pixels (issue #223, ADR-097). */
describe('OpenRouterProvider pictures on a user message', () => {
  it('sends them as image parts after the text, and leaves other messages plain', async () => {
    let sent = '';
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        sent = String(init.body);
        return Promise.resolve(
          streamResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]),
        );
      }),
    );

    await collect(
      provider().stream({
        ...request,
        messages: [
          { role: 'system', content: 'Kontext' },
          {
            role: 'user',
            content: 'Was steht da?',
            images: [{ mimeType: 'image/png', data: 'AAAA' }],
          },
        ],
      }),
    );

    const body = JSON.parse(sent) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: 'system', content: 'Kontext' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Was steht da?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
    ]);
  });

  it('sends a labelled picture behind its label, so the model knows where it comes from', async () => {
    let sent = '';
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        sent = String(init.body);
        return Promise.resolve(
          streamResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]),
        );
      }),
    );

    await collect(
      provider().stream({
        ...request,
        messages: [
          {
            role: 'user',
            content: 'Was steht da?',
            images: [
              { mimeType: 'image/png', data: 'CHAT', label: 'Bild der Nutzerin' },
              { mimeType: 'image/png', data: 'PAGE', label: 'Bild der Seite' },
            ],
          },
        ],
      }),
    );

    const body = JSON.parse(sent) as { messages: unknown[] };
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Was steht da?' },
          { type: 'text', text: 'Bild der Nutzerin' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,CHAT' } },
          { type: 'text', text: 'Bild der Seite' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,PAGE' } },
        ],
      },
    ]);
  });
});
