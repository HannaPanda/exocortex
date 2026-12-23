import { describe, expect, it } from 'vitest';

import { createEmbeddingClient, EMBEDDING_INPUT_TOO_LONG } from './embedding-provider';
import { LocalEmbeddingProvider } from './local-embedding-provider';

type Body = { model: string; input: string[]; dimensions?: number; truncate: boolean };

function server(answer: (body: Body) => Response | Promise<Response>) {
  const bodies: Body[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    return answer(body);
  }) as unknown as typeof fetch;
  return {
    bodies,
    provider: new LocalEmbeddingProvider({ baseUrl: 'http://models.test/', fetchImpl }),
  };
}

const vectors = (body: Body, value = 2) =>
  Response.json({
    embeddings: body.input.map(() => Array.from({ length: body.dimensions ?? 768 }, () => value)),
    prompt_eval_count: body.input.length,
  });

const request = { model: 'embeddinggemma-2:270m', dimensions: 256, correlationId: 'c' };

describe('LocalEmbeddingProvider (issue #153)', () => {
  it('sends one text at a time in order and hands over unit vectors', async () => {
    const { bodies, provider } = server((body) => vectors(body));
    const result = await provider.embed({
      ...request,
      input: Array.from({ length: 3 }, (_, index) => `Text ${String(index)}`),
    });
    expect(bodies.map((body) => body.input.length)).toEqual([1, 1, 1]);
    expect(bodies[0]).toMatchObject({ truncate: false, dimensions: 256 });
    expect(result.vectors).toHaveLength(3);
    expect(Math.hypot(...result.vectors[0]!)).toBeCloseTo(1);
    expect(result.totalTokens).toBe(3);
  });

  it('lets a question pass a list that is still being worked through', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { provider } = server(async (body) => {
      if (body.input[0] === 'Seite') await held;
      return vectors(body);
    });
    const list = provider.embed({ ...request, input: ['Seite'] });
    const question = await provider.embed({ ...request, input: ['Frage'], purpose: 'query' });
    expect(question.vectors).toHaveLength(1);
    release();
    await list;
  });

  it('lets two lists take turns, one request at a time', async () => {
    let running = 0;
    const { provider, bodies } = server(async (body) => {
      running += 1;
      expect(running).toBe(1);
      await Promise.resolve();
      running -= 1;
      return vectors(body);
    });
    await Promise.all([
      provider.embed({ ...request, input: Array.from({ length: 3 }, () => 'lang') }),
      provider.embed({ ...request, input: ['kurz'] }),
    ]);
    expect(bodies.map((body) => body.input[0])).toEqual(['lang', 'kurz', 'lang', 'lang']);
  });

  it.each([
    ['too few vectors', () => Response.json({ embeddings: [] })],
    ['another length', () => Response.json({ embeddings: [[1, 2]] })],
    ['no direction', () => Response.json({ embeddings: [Array.from({ length: 256 }, () => 0)] })],
    ['no JSON', () => new Response('<html>')],
  ])('refuses %s', async (_name, answer) => {
    const { provider } = server(answer);
    await expect(provider.embed({ ...request, input: ['a'] })).rejects.toMatchObject({
      code: 'ai_embedding_invalid',
    });
  });

  it('says a server that is gone is unavailable, without its words', async () => {
    const gone = server(() => Promise.reject(new TypeError('connect ECONNREFUSED 10.0.0.1')));
    const error: unknown = await gone.provider
      .embed({ ...request, input: ['geheim'] })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'ai_embedding_unavailable' });
    expect(String(error)).not.toMatch(/geheim|10\.0/u);
  });

  it('is asked once more with a shorter text when one was too long', async () => {
    const { bodies, provider } = server((body) =>
      body.input[0]!.length > 2048
        ? new Response('{"error":"the input length exceeds the context length"}', { status: 400 })
        : vectors(body),
    );
    const client = createEmbeddingClient({ openrouter: null, local: provider })!;
    const answer = await client.embed({
      texts: ['9'.repeat(9_000)],
      model: 'local/embeddinggemma-2:270m@256',
      correlationId: 'c',
      workspaceId: 'w',
    });
    expect(answer).toHaveLength(1);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ model: 'embeddinggemma-2:270m', dimensions: 256 });
    expect(EMBEDDING_INPUT_TOO_LONG).toBe('ai_embedding_input_too_long');
  });
});

describe('createEmbeddingClient with two providers', () => {
  it('asks the provider the slug names and never the other one', async () => {
    const { bodies, provider } = server((body) => vectors(body));
    const client = createEmbeddingClient({ openrouter: null, local: provider })!;
    await expect(
      client.embed({
        texts: ['a'],
        model: 'openai/text-embedding-3-small',
        correlationId: 'c',
        workspaceId: 'w',
      }),
    ).rejects.toMatchObject({ code: 'ai_embedding_unavailable' });
    expect(bodies).toHaveLength(0);
    expect(createEmbeddingClient({ openrouter: null, local: null })).toBeNull();
  });

  it('words and cuts a text for the model that will read it', () => {
    const client = createEmbeddingClient({ openrouter: null, local: server(vectors).provider })!;
    const page = { kind: 'document' as const, title: 'Titel', text: 'Wort '.repeat(20_000) };
    const hosted = client.prepare(page, 'openai/text-embedding-3-small');
    const local = client.prepare(page, 'local/embeddinggemma-2:270m');
    expect(hosted.startsWith('Titel\n\nWort')).toBe(true);
    expect(local.startsWith('title: Titel | text: Wort')).toBe(true);
    expect(local.length).toBeLessThan(hosted.length);
  });
});
