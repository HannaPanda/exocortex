import { AiProviderError } from './provider';

/**
 * How long anybody waits for a vector (issue #156).
 *
 * A search has its full-text answer before it asks for a vector, so a model
 * that hangs may cost it seconds and no more. A page being indexed waits
 * longer, but not for ever: a hanging request would hold its worker.
 */
export const QUERY_TIMEOUT_MS = 5_000;
export const HOSTED_DOCUMENT_TIMEOUT_MS = 60_000;

/** After this many questions in a row without an answer, the next ones do not ask. */
export const QUERY_FAILURES_BEFORE_PAUSE = 3;
export const QUERY_PAUSE_MS = 30_000;

/**
 * Stops asking a provider that is not answering, for a short while.
 *
 * Without it every search during an outage waits out the whole time limit.
 * When the pause is over one question goes through as a test: its answer ends
 * the outage, its failure starts the next pause. Only questions are counted
 * and held back. Indexing keeps its own pace and may fail for reasons of its
 * own, a page that is too long for one.
 */
export class QueryPause {
  private failures = 0;
  private pausedUntil = 0;

  constructor(private readonly now: () => number = Date.now) {}

  async run<T>(ask: () => Promise<T>): Promise<T> {
    if (this.failures >= QUERY_FAILURES_BEFORE_PAUSE) {
      if (this.now() < this.pausedUntil) {
        throw new AiProviderError(
          'ai_embedding_unavailable',
          'The embedding provider did not answer the last questions; not asked again yet.',
        );
      }
      // Taken by this question, so the ones beside it do not all test at once.
      this.pausedUntil = this.now() + QUERY_PAUSE_MS;
    }
    try {
      const answer = await ask();
      this.failures = 0;
      return answer;
    } catch (error) {
      this.failures += 1;
      this.pausedUntil = this.now() + QUERY_PAUSE_MS;
      throw error;
    }
  }
}
