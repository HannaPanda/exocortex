import { createHash } from 'node:crypto';

import { z } from 'zod';

import { type EmbeddingInput, parseEmbeddingModel, wordEmbeddingInput } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { chargedEmbeddings, type OnCharge } from './charged';
import {
  boundEmbeddingInputByBytes,
  EMBEDDING_MAX_INPUT_TOKENS,
  EMBEDDING_TOKEN_BUDGET,
  fitEmbeddingInput,
} from './embedding-budget';
import { HOSTED_DOCUMENT_TIMEOUT_MS, QUERY_TIMEOUT_MS, QueryPause } from './embedding-patience';
import { AiProviderError } from './provider';

/**
 * Turning text into a vector.
 *
 * Deliberately a separate contract from `AiProvider`: an embedding model does
 * not chat, has no tools, no streaming and no finish reason, and modelling it
 * as a degenerate chat provider would put six unused fields on every call.
 * What both share is the safety gate -- a provider without an API key refuses
 * rather than silently making paid calls.
 */

/** What every hosted model is asked for; a local one has its own (`parseEmbeddingModel`). */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Longest text one embedding is built from, in characters.
 *
 * Only the first cut, and a cheap one: what really bounds an input is the token
 * budget in `embedding-budget.ts` (issue #329), because a character costs a
 * different number of tokens depending on what it is. Prose reaches the token
 * budget at about 22000 characters, a table of figures at about 12000, so this
 * ceiling only keeps the estimate from reading further than it ever could use.
 * A page longer than what fits loses its tail from the *semantic* whole-page
 * vector only: full-text search still sees every word, and the passages of
 * ADR-034 reach well beyond it.
 */
export const EMBEDDING_MAX_CHARS = 24_000;

/** Texts sent in one request. OpenRouter accepts far more; this bounds one failure. */
export const EMBEDDING_BATCH_SIZE = 32;

export interface EmbeddingRequest {
  /** One vector comes back per entry, in the same order. */
  input: readonly string[];
  model: string;
  /**
   * Dimension the caller needs. Models of the `text-embedding-3` family and
   * Gemini's shorten their output on request (Matryoshka), which is what lets a
   * 3072-dimension model be stored in a 1536-dimension column. A provider that
   * cannot honour it must return its natural length and let the caller refuse.
   */
  dimensions?: number;
  correlationId: string;
  /** A question somebody waits for, or pages being indexed: decides how long is waited. */
  purpose?: 'query' | 'document';
  /** The workspace the call is made for; a hosted provider's key depends on it (issue #418). */
  workspaceId?: string;
  signal?: AbortSignal;
}

export interface EmbeddingResult {
  vectors: readonly (readonly number[])[];
  model: string;
  totalTokens: number;
  /** Micro-USD as the provider reported it, `null` when it reports no cost. */
  costMicroUsd: number | null;
}

export interface EmbeddingProvider {
  readonly id: string;
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>;
}

const embeddingResponseSchema = z.object({
  data: z.array(
    z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number()) }),
  ),
  model: z.string().optional(),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .optional(),
});

/**
 * The code a refusal for length is raised with, so the bridge below can tell it
 * from an outage. Anything else the provider refuses stays
 * `ai_embedding_unavailable`.
 */
export const EMBEDDING_INPUT_TOO_LONG = 'ai_embedding_input_too_long';

/**
 * Whether the provider refused because an input was longer than the model
 * takes. OpenAI says "maximum input length is 8192 tokens" and OpenRouter passes
 * that through; the other phrasings are what other upstreams answer with.
 */
function isLengthRefusal(status: number, detail: string): boolean {
  return (
    (status === 400 || status === 413) &&
    /maximum (?:input|context) length|too many tokens|token limit|input is too long/i.test(detail)
  );
}

export interface OpenRouterEmbeddingProviderOptions {
  apiKey: string;
  baseUrl: string;
  logger: Logger;
  /** Public application URL, sent as `HTTP-Referer` as OpenRouter recommends. */
  appUrl: string;
}

/**
 * OpenRouter's `/embeddings` endpoint, which is OpenAI-shaped.
 *
 * Using the account that already drives the rest of the AI features is the
 * whole reason semantic search needs no second service, no container and no
 * additional key: `openai/text-embedding-3-small` costs about two cents per
 * million tokens, so indexing a workspace is cents, not euros.
 */
export class OpenRouterEmbeddingProvider implements EmbeddingProvider {
  public readonly id = 'openrouter';

  constructor(private readonly options: OpenRouterEmbeddingProviderOptions) {}

  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    if (this.options.apiKey.length === 0) {
      throw new AiProviderError(
        'ai_embedding_unavailable',
        'Embeddings are enabled but OPENROUTER_API_KEY is empty.',
      );
    }
    if (request.input.length === 0) {
      return { vectors: [], model: request.model, totalTokens: 0, costMicroUsd: null };
    }

    const limit = AbortSignal.timeout(
      request.purpose === 'query' ? QUERY_TIMEOUT_MS : HOSTED_DOCUMENT_TIMEOUT_MS,
    );
    const response = await fetch(`${this.options.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': this.options.appUrl,
        'X-Title': 'eXocortex',
      },
      body: JSON.stringify({
        model: request.model,
        input: request.input,
        ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions }),
      }),
      signal: request.signal === undefined ? limit : AbortSignal.any([request.signal, limit]),
    }).catch((error: unknown) => {
      throw new AiProviderError(
        'ai_embedding_unavailable',
        `OpenRouter did not answer (${error instanceof Error ? error.name : 'error'}).`,
      );
    });

    if (!response.ok) {
      const detail = await response.text();
      this.options.logger.error('Embedding request failed', undefined, {
        status: response.status,
        model: request.model,
        correlationId: request.correlationId,
      });
      throw new AiProviderError(
        isLengthRefusal(response.status, detail)
          ? EMBEDDING_INPUT_TOO_LONG
          : 'ai_embedding_unavailable',
        `OpenRouter responded with ${response.status}: ${detail.slice(0, 200)}`,
        { status: response.status },
      );
    }

    const parsed = embeddingResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new AiProviderError(
        'ai_embedding_invalid',
        'OpenRouter returned an embedding response in an unexpected shape.',
      );
    }

    /**
     * The wire format carries an explicit `index` and is not promised to arrive
     * in order, so the vectors are placed by index rather than by position. A
     * gap means the response is unusable: silently embedding page A with page
     * B's vector would poison the index in a way nothing later detects.
     */
    const byIndex = new Map(parsed.data.data.map((entry) => [entry.index, entry.embedding]));
    const vectors: number[][] = [];
    for (let index = 0; index < request.input.length; index += 1) {
      const vector = byIndex.get(index);
      if (vector === undefined) {
        throw new AiProviderError(
          'ai_embedding_invalid',
          `OpenRouter returned ${parsed.data.data.length} embeddings for ${request.input.length} inputs.`,
        );
      }
      vectors.push(vector);
    }

    const usage = parsed.data.usage;
    return {
      vectors,
      model: parsed.data.model ?? request.model,
      totalTokens: usage?.total_tokens ?? usage?.prompt_tokens ?? 0,
      // Not rounded: a question costs a fraction of a micro-dollar.
      costMicroUsd: usage?.cost === undefined ? null : usage.cost * 1_000_000,
    };
  }
}

/**
 * Deterministic offline embeddings.
 *
 * Hashes every word into one of `dimensions` buckets and normalises the result,
 * which gives two texts sharing vocabulary a high cosine similarity and two
 * unrelated texts a low one. That is not semantics -- it cannot see that
 * "Termin" and "Verabredung" are the same thing -- but it makes the whole
 * pipeline (write, index, search, rank) exercisable in tests and on a
 * deployment running `AI_PROVIDER=mock`, without an account and without
 * network. The same reasoning as `MockImageGenerator`.
 */
export class MockEmbeddingProvider implements EmbeddingProvider {
  public readonly id = 'mock';

  constructor(private readonly dimensions: number = EMBEDDING_DIMENSIONS) {}

  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    const size = request.dimensions ?? this.dimensions;
    return {
      vectors: request.input.map((text) => hashEmbedding(text, size)),
      model: request.model,
      totalTokens: 0,
      costMicroUsd: 0,
    };
  }
}

/** Exported for the adapter's tests, which need the same vector the mock builds. */
export function hashEmbedding(text: string, dimensions: number): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const words = text.toLowerCase().split(/[^\p{Letter}\p{Number}_]+/u);
  for (const word of words) {
    if (word.length === 0) continue;
    const digest = createHash('sha256').update(word).digest();
    const bucket = digest.readUInt32BE(0) % dimensions;
    // The sign spreads the vocabulary over the whole space instead of piling
    // every word into the positive orthant, where everything looks similar.
    const sign = digest.readUInt8(4) % 2 === 0 ? 1 : -1;
    vector[bucket] = (vector[bucket] ?? 0) + sign;
  }
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (length === 0) {
    // An empty or punctuation-only text has no direction. A zero vector is
    // undefined under cosine distance, so it gets one arbitrary but stable axis.
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / length);
}

/** Who can answer; `null` where this deployment has no way to ask. */
export interface EmbeddingProviders {
  openrouter: EmbeddingProvider | null;
  local: EmbeddingProvider | null;
}

/** Kept free below a local model's limit: the estimate is a little off either way. */
const LOCAL_TOKEN_MARGIN = 150;

/**
 * The providers in the shape `packages/database`'s `HybridSearchAdapter` wants.
 *
 * The adapter cannot import this package (the dependency graph forbids it), so
 * it declares its own `EmbeddingClient` port and this satisfies it
 * structurally. Written once here rather than in both composition roots; if
 * the two shapes ever drift, the assignment in `apps/api` and `apps/worker`
 * stops compiling, which is where it should be noticed.
 *
 * The slug names the provider (`parseEmbeddingModel`, ADR-146), and nothing
 * else ever answers for it: vectors of another model would be compared with
 * an index they have nothing to do with.
 *
 * A question is held back for a while when the last ones got no answer
 * (`QueryPause`, issue #156); the caller has a full-text answer already.
 *
 * `prepare` words a text for its model and cuts it to the token budget (issue
 * #329), so that what the adapter hashes is exactly what is sent. `embed` adds
 * the one answer an estimate cannot give itself: when the provider still
 * refuses for length, the same request goes out once more with every input
 * that could have been the culprit cut to the byte bound, which no tokenizer
 * of this family can exceed. Only an input longer than the bound in bytes can
 * be over the limit in tokens, so a passage in the same request is sent
 * unchanged. The row keeps the hash of the fitted text, which is what stops
 * the backfill from asking again: the page is settled, with a shorter
 * whole-page vector than it could have had.
 */
export function createEmbeddingClient(providers: EmbeddingProviders): {
  prepare(input: EmbeddingInput, model: string): string;
  embed(input: {
    texts: readonly string[];
    model: string;
    correlationId: string;
    purpose?: 'query' | 'document';
    workspaceId: string;
  }): Promise<readonly (readonly number[])[]>;
} | null {
  if (providers.openrouter === null && providers.local === null) return null;
  // One pause per payer for the hosted provider: a workspace whose own key ran
  // out must not stop everybody else's questions (issue #418).
  const pauses = new Map<string, QueryPause>();
  const pauseFor = (payer: string): QueryPause => {
    const known = pauses.get(payer) ?? new QueryPause();
    pauses.set(payer, known);
    return known;
  };
  return {
    prepare: (input, slug) => {
      const model = parseEmbeddingModel(slug);
      const worded = wordEmbeddingInput(input, model?.prompts ?? 'plain');
      // The hosted budget is part of what every stored hash was built from.
      const budget =
        model?.provider === 'local'
          ? model.maxInputTokens - LOCAL_TOKEN_MARGIN
          : EMBEDDING_TOKEN_BUDGET;
      return fitEmbeddingInput(worded.slice(0, EMBEDDING_MAX_CHARS), budget).trim();
    },
    embed: async (input) => {
      const model = parseEmbeddingModel(input.model);
      const provider = model === null ? null : providers[model.provider];
      if (model === null || provider === null) {
        throw new AiProviderError(
          'ai_embedding_unavailable',
          model === null
            ? 'The embedding model is not one this deployment can name.'
            : `This deployment has no ${model.provider} embedding provider.`,
        );
      }
      const send = async (texts: readonly string[], correlationId: string) =>
        (
          await provider.embed({
            input: texts,
            model: model.name,
            dimensions: model.dimensions,
            correlationId,
            purpose: input.purpose ?? 'document',
            workspaceId: input.workspaceId,
          })
        ).vectors;
      const answer = async () => {
        try {
          return await send(input.texts, input.correlationId);
        } catch (error) {
          if (!(error instanceof AiProviderError) || error.code !== EMBEDDING_INPUT_TOO_LONG) {
            throw error;
          }
          // Room for the tokens a model adds around a text itself.
          const bound =
            model.provider === 'local' ? model.maxInputTokens - 8 : EMBEDDING_MAX_INPUT_TOKENS;
          const bounded = input.texts.map((text) => boundEmbeddingInputByBytes(text, bound));
          return send(bounded, `${input.correlationId}-bounded`);
        }
      };
      if (input.purpose !== 'query') return answer();
      return pauseFor(model.provider === 'local' ? 'local' : input.workspaceId).run(answer);
    },
  };
}

export interface CreateEmbeddingProviderOptions {
  providerId: 'mock' | 'openrouter';
  logger: Logger;
  appUrl: string;
  apiKey: string;
  baseUrl: string;
}

/**
 * Resolves the embedding provider, or `null` when it cannot work.
 *
 * Same gate as `createVisionPreprocessor`: without a key there is nothing to
 * call, and `null` means "semantic search is unavailable", not "something
 * broke" -- the hybrid adapter then answers from full-text alone. The model is
 * not part of this: it is a runtime setting (ADR-013) and travels per request.
 */
export function createEmbeddingProvider(
  options: CreateEmbeddingProviderOptions,
): EmbeddingProvider | null {
  if (options.providerId === 'mock') return new MockEmbeddingProvider();
  if (options.apiKey.length === 0) return null;
  return new OpenRouterEmbeddingProvider({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    logger: options.logger,
    appUrl: options.appUrl,
  });
}

/**
 * The embedding provider with its key resolved on every request (issue #406,
 * stage 3), or `null` when no key could ever be there.
 *
 * `keyFor` is the connection resolver's answer for the purpose `embedding` and
 * the workspace the call is made for: the deployment's connection, or the
 * workspace's own where the deployment's key may not be used (issue #418);
 * never a person's. The model is the same whoever pays, so index and query
 * stay in one space (ADR-020). A connection switched off stops the next
 * request, and the hybrid adapter answers from full text. It counts its own
 * calls (ADR-153), because only the call knows who paid.
 */
export function createKeyedEmbeddingProvider(
  options: Omit<CreateEmbeddingProviderOptions, 'apiKey'> & {
    /** Whether any key can exist here, the deployment's or a stored one; without one nothing is ever asked. */
    configured: boolean;
    keyFor: (workspaceId: string) => Promise<{ apiKey: string; ownKey: boolean }>;
    onCharge: (ownKey: boolean) => OnCharge;
  },
): EmbeddingProvider | null {
  if (options.providerId === 'mock') return new MockEmbeddingProvider();
  if (!options.configured) return null;
  return {
    id: 'openrouter',
    async embed(request) {
      if (request.workspaceId === undefined) {
        throw new AiProviderError(
          'ai_embedding_unavailable',
          'A hosted embedding call has to name the workspace it is made for.',
        );
      }
      const { apiKey, ownKey } = await options.keyFor(request.workspaceId);
      const provider = new OpenRouterEmbeddingProvider({
        apiKey,
        baseUrl: options.baseUrl,
        logger: options.logger,
        appUrl: options.appUrl,
      });
      return chargedEmbeddings(provider, options.onCharge(ownKey)).embed(request);
    },
  };
}
