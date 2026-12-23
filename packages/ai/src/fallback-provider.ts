import { type Logger } from '@exocortex/logger';

import {
  type AiGenerateRequest,
  type AiGenerateResult,
  type AiOpsObserver,
  type AiProvider,
  AiProviderError,
  type AiStreamEvent,
} from './provider';

/**
 * The upstream statuses that say "not now, not from me": a used-up quota or
 * plan (402, 429), a timeout (408) and an upstream fault (5xx). A 400, 401,
 * 403 or 404 is about the request or the key, and another provider answering
 * it would hide a fault somebody has to fix.
 */
export function isFallbackStatus(status: number | null | undefined): boolean {
  if (status === null || status === undefined) return false;
  return status === 402 || status === 408 || status === 429 || status >= 500;
}

/**
 * How long a streamed turn may stay silent, reasoning included, before the next
 * provider is asked. Measured on this deployment's 3400 turns: 99 of 100 were
 * finished altogether after 31 seconds, and the ones that hung sat out the
 * upstream's own 300 seconds first.
 */
export const FIRST_EVENT_TIMEOUT_MS = 90_000;

export interface FallbackOptions {
  logger: Logger;
  /** The secondary's model for the primary's, or null when there is none to fall back to. */
  modelFor: (model: string | undefined) => string | null;
  /** Told about every turn the secondary answered, so it is counted, not only logged (issue #385). */
  ops?: AiOpsObserver;
  /** `FIRST_EVENT_TIMEOUT_MS` unless a test says otherwise. */
  firstEventTimeoutMs?: number;
  /**
   * Told the moment a turn is handed on, before the secondary is asked
   * (issue #406): the run records which connection stepped in and why. Never
   * awaited and never allowed to fail the turn.
   */
  onFellBack?: (event: { status: number | null; model: string; fallbackModel: string }) => void;
}

/**
 * A provider that hands a refused turn to a second one (issue #187).
 *
 * Only a refusal before the answer began counts: an error status on the
 * response itself, a request that never reached the upstream, or a stream that
 * says nothing at all for `FIRST_EVENT_TIMEOUT_MS`. Once a single
 * fragment has arrived the turn belongs to the primary, because replaying it
 * elsewhere could write twice what the first half already set in motion. The
 * secondary reports its own `start` and usage, so the run records truthfully
 * who answered and who was paid. Whether to wrap at all is the caller's
 * decision, made from the opt-in setting `ai.subscriptionFallback`.
 */
export function withFallback(
  primary: AiProvider,
  secondary: AiProvider,
  options: FallbackOptions,
): AiProvider {
  const rerouted = (
    request: AiGenerateRequest,
    status: number | null,
  ): AiGenerateRequest | null => {
    if (request.signal?.aborted === true) return null;
    const model = options.modelFor(request.model);
    if (model === null) return null;
    options.logger.info('Provider refused the turn; falling back', {
      correlationId: request.correlationId,
      from: primary.id,
      to: secondary.id,
      status,
      model: request.model,
      fallbackModel: model,
    });
    try {
      options.onFellBack?.({ status, model: request.model ?? '', fallbackModel: model });
    } catch {
      // Recording a fallback must never fail the turn it records.
    }
    // The primary's routing plan describes the primary's endpoints, so it
    // cannot travel along; the secondary plans with its own configuration.
    return { ...request, model, routing: undefined };
  };
  const counted = (
    request: AiGenerateRequest,
    next: AiGenerateRequest,
    status: number | null,
    costMicroUsd: number | null,
  ) => {
    try {
      options.ops?.fellBack({
        from: primary.id,
        to: secondary.id,
        model: request.model ?? '',
        fallbackModel: next.model ?? '',
        status,
        costMicroUsd,
      });
    } catch {
      // Counting a fallback must never fail the answer it counts.
    }
  };

  return {
    id: primary.id,
    capabilities: primary.capabilities,

    async generate(request: AiGenerateRequest): Promise<AiGenerateResult> {
      try {
        return await primary.generate(request);
      } catch (error: unknown) {
        const status = refusalStatus(error);
        if (status === undefined) throw error;
        const next = rerouted(request, status);
        if (next === null) throw error;
        const result = await secondary.generate(next);
        counted(request, next, status, result.usage.providerCostMicroUsd);
        return result;
      }
    },

    async *stream(request: AiGenerateRequest): AsyncIterable<AiStreamEvent> {
      const silence = new AbortController();
      const signal =
        request.signal === undefined
          ? silence.signal
          : AbortSignal.any([request.signal, silence.signal]);
      const iterator = primary.stream({ ...request, signal })[Symbol.asyncIterator]();
      const deadline = Date.now() + (options.firstEventTimeoutMs ?? FIRST_EVENT_TIMEOUT_MS);
      let opening: Opening | null = null;
      let next: AiGenerateRequest | null = null;
      let refusedWith: number | null = null;

      // Read up to the first event that is not `start`, deciding before
      // anything reaches the caller. Nothing is yielded inside the `try`, so
      // an error the caller throws into this generator is never mistaken for
      // the provider's.
      try {
        opening = await readOpening(iterator, deadline, () => {
          next = rerouted(request, null);
          if (next === null) return false;
          // Ends the silent request; what it still says is nobody's.
          silence.abort();
          return true;
        });
        const refusal = openingRefusal(opening);
        if (refusal !== undefined) {
          refusedWith = refusal;
          next = rerouted(request, refusal);
        }
      } catch (error: unknown) {
        const status = refusalStatus(error);
        if (status === undefined) throw error;
        refusedWith = status;
        next = rerouted(request, status);
        if (next === null) throw error;
      }

      if (next !== null) {
        // Not awaited: a silent provider's generator only returns once its
        // request has let go.
        void iterator.return?.().catch(() => undefined);
        const onward: AiGenerateRequest = next;
        yield* relayCounted(secondary.stream(onward), (cost) =>
          counted(request, onward, refusedWith, cost),
        );
        return;
      }
      if (opening === null) return;
      yield* opening.held;
      if (opening.first.done === true) return;
      yield opening.first.value;
      while (true) {
        const result = await iterator.next();
        if (result.done === true) return;
        yield result.value;
      }
    },
  };
}

/** A stream up to its first event that says something. */
interface Opening {
  /** The `start` events before it. */
  held: AiStreamEvent[];
  first: IteratorResult<AiStreamEvent>;
}

/**
 * Reads a stream's opening. When it stays silent past the deadline,
 * `giveUp` decides: true leaves the stream, false keeps waiting for it.
 */
async function readOpening(
  iterator: AsyncIterator<AiStreamEvent>,
  deadline: number,
  giveUp: () => boolean,
): Promise<Opening | null> {
  const held: AiStreamEvent[] = [];
  while (true) {
    const pending = iterator.next();
    if (!(await settlesBy(pending, deadline)) && giveUp()) {
      pending.catch(() => undefined);
      return null;
    }
    const first = await pending;
    if (first.done === true || first.value.type !== 'start') return { held, first };
    held.push(first.value);
  }
}

/** The status an opening was refused with when another provider may step in, else undefined. */
function openingRefusal(opening: Opening | null): number | null | undefined {
  if (opening === null || opening.first.done === true) return undefined;
  const { value } = opening.first;
  if (value.type !== 'error' || !isFallbackStatus(value.status)) return undefined;
  return value.status ?? null;
}

/** Whether `pending` settles, either way, before `deadline`. */
async function settlesBy(pending: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
  });
  const settled = pending.then(
    () => true as const,
    () => true as const,
  );
  try {
    return await Promise.race([settled, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Passes the secondary's stream on and reports what it charged once it
 * finished an answer (issue #385); a stream that broke off is not counted.
 */
async function* relayCounted(
  events: AsyncIterable<AiStreamEvent>,
  onAnswered: (costMicroUsd: number | null) => void,
): AsyncIterable<AiStreamEvent> {
  let cost: number | null = null;
  let answered = false;
  for await (const event of events) {
    if (event.type === 'usage') cost = event.usage.providerCostMicroUsd;
    if (event.type === 'done') answered = true;
    yield event;
  }
  if (answered) onAnswered(cost);
}

/**
 * The status that makes a thrown error a refusal another provider may take:
 * the HTTP status of a provider error, `null` for a request that never got an
 * answer at all (the network), `undefined` for anything else.
 */
function refusalStatus(error: unknown): number | null | undefined {
  if (error instanceof AiProviderError) {
    return isFallbackStatus(error.status) ? error.status : undefined;
  }
  if (error instanceof Error && error.name === 'AbortError') return undefined;
  return error instanceof TypeError ? null : undefined;
}

/** One connection that may step in, with the model it is asked for. */
export interface FallbackStep {
  provider: AiProvider;
  /** The model this step is asked for, in place of the one before it. */
  model: string;
  /** Told when this step is asked; see `FallbackOptions.onFellBack`. */
  onFellBack?: FallbackOptions['onFellBack'];
}

/**
 * A provider that hands a refused turn down a list (issue #406, stage 2): a
 * person's own connections in the order they set, each asked only when the
 * one before it refused before its answer began. The same rule as
 * `withFallback` at every step, because it is `withFallback` at every step:
 * never after a fragment, only for a status that says "not now" (or no answer
 * at all), and each step reports its own `start` and usage, so the run
 * records truthfully who answered.
 *
 * `firstModel` is the model the primary is asked for. A step maps only that
 * one model onto its own, so a request for anything else (a summary on a
 * configured model) is never rerouted by a list built for the run's model.
 */
export function withFallbackChain(
  primary: AiProvider,
  firstModel: string,
  steps: readonly FallbackStep[],
  options: Omit<FallbackOptions, 'modelFor' | 'onFellBack'>,
): AiProvider {
  const [next, ...rest] = steps;
  if (next === undefined) return primary;
  const tail = withFallbackChain(next.provider, next.model, rest, options);
  return withFallback(primary, tail, {
    ...options,
    modelFor: (model) => (model === firstModel ? next.model : null),
    ...(next.onFellBack === undefined ? {} : { onFellBack: next.onFellBack }),
  });
}
