import { z } from 'zod';

import { QUERY_TIMEOUT_MS } from './embedding-patience';
import {
  EMBEDDING_INPUT_TOO_LONG,
  type EmbeddingProvider,
  type EmbeddingRequest,
  type EmbeddingResult,
} from './embedding-provider';
import { AiProviderError } from './provider';

/**
 * Embeddings from the deployment's own model server (issue #153, ADR-146):
 * Ollama's `/api/embed`, which takes a list, a length and answers in order.
 *
 * A CPU answers a question in a tenth of a second and a page in several, and
 * it does one thing at a time, whatever it is told about parallel requests. So
 * every text is a request of its own, one after the other: a question then
 * waits for one text and not for four, which took longer than it is willing
 * to wait (issue #156). It gives up early, because full text has already
 * answered it.
 */
const TEXTS_PER_REQUEST = 1;
const DOCUMENT_TIMEOUT_MS = 180_000;

const responseSchema = z.object({
  embeddings: z.array(z.array(z.number())),
  prompt_eval_count: z.number().optional(),
});

export interface LocalEmbeddingProviderOptions {
  baseUrl: string;
  /** Tests only; `fetch` otherwise. */
  fetchImpl?: typeof fetch;
}

export class LocalEmbeddingProvider implements EmbeddingProvider {
  public readonly id = 'local';
  /**
   * The small requests of this process, one after another. Two lists take
   * turns, so an edited page does not wait behind a long one, and a question
   * does not wait here at all.
   */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: LocalEmbeddingProviderOptions) {}

  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    const vectors: number[][] = [];
    let totalTokens = 0;
    for (let start = 0; start < request.input.length; start += TEXTS_PER_REQUEST) {
      const texts = request.input.slice(start, start + TEXTS_PER_REQUEST);
      const answer =
        request.purpose === 'query'
          ? await this.ask(request, texts, QUERY_TIMEOUT_MS)
          : await this.inTurn(() => this.ask(request, texts, DOCUMENT_TIMEOUT_MS));
      if (answer.embeddings.length !== texts.length) {
        throw invalid(
          `${String(answer.embeddings.length)} embeddings for ${String(texts.length)} inputs`,
        );
      }
      for (const vector of answer.embeddings) vectors.push(unitVector(vector, request.dimensions));
      totalTokens += answer.prompt_eval_count ?? 0;
    }
    return { vectors, model: request.model, totalTokens, costMicroUsd: 0 };
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async ask(
    request: EmbeddingRequest,
    texts: readonly string[],
    timeoutMs: number,
  ): Promise<z.infer<typeof responseSchema>> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(
        `${this.options.baseUrl.replace(/\/+$/u, '')}/api/embed`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: request.model,
            input: texts,
            // A cut text is this side's decision, never a silent one.
            truncate: false,
            ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions }),
          }),
          redirect: 'error',
          signal:
            request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]),
        },
      );
    } catch (error) {
      throw new AiProviderError(
        'ai_embedding_unavailable',
        `The local embedding server did not answer (${error instanceof Error ? error.name : 'error'}).`,
      );
    }
    if (!response.ok) {
      const detail = await response.text();
      const tooLong =
        response.status === 400 && /exceeds the context length|input length/iu.test(detail);
      throw new AiProviderError(
        tooLong ? EMBEDDING_INPUT_TOO_LONG : 'ai_embedding_unavailable',
        `The local embedding server responded with ${String(response.status)}.`,
        { status: response.status },
      );
    }
    const parsed = responseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw invalid('an answer in an unexpected shape');
    return parsed.data;
  }
}

function invalid(what: string): AiProviderError {
  return new AiProviderError(
    'ai_embedding_invalid',
    `The local embedding server returned ${what}.`,
  );
}

/**
 * The vector at unit length and at the length asked for. A shortened vector
 * is not a unit vector any more, and half precision turns this model's
 * numbers into NaN without an error; both would rank wrongly in silence.
 */
function unitVector(vector: readonly number[], dimensions: number | undefined): number[] {
  if (dimensions !== undefined && vector.length !== dimensions) {
    throw invalid(`${String(vector.length)} dimensions instead of ${String(dimensions)}`);
  }
  const length = Math.hypot(...vector);
  if (!Number.isFinite(length) || length === 0) throw invalid('a vector without a direction');
  return vector.map((value) => value / length);
}

/** The provider of `EMBEDDING_LOCAL_BASE_URL`, null where a deployment runs none. */
export function localEmbeddingProvider(baseUrl: string | undefined): EmbeddingProvider | null {
  return baseUrl === undefined ? null : new LocalEmbeddingProvider({ baseUrl });
}
