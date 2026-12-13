/**
 * The token figures of a Chat Completions `usage` object, read as the
 * provider reported them (issue #392).
 *
 * Only numbers are read here. The thinking itself arrives as text in
 * `delta.reasoning` and is never kept (ADR-087); its size is what the
 * provider says in `completion_tokens_details.reasoning_tokens`, and a
 * provider that says nothing has a size nobody knows: `null`, never `0`.
 */

/** The numeric part of a `usage` object as OpenRouter and Cline send it. */
export interface CompletionUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    /** OpenRouter's name for tokens written into a prompt cache. */
    cache_write_tokens?: number;
  };
  /** Cline's name for the same, beside `prompt_tokens_details`. */
  cache_creation_input_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

/**
 * How a provider's `reasoning_tokens` relate to its `completion_tokens`.
 *
 * `included`: the thinking is a part of the output figure, as the OpenAI
 * format defines it. Measured on 2026-12-13 for OpenRouter and for Cline,
 * streamed and not, with DeepSeek V4.1 Flash 1017: `total_tokens` was
 * `prompt_tokens + completion_tokens` every time, and `completion_tokens`
 * minus `reasoning_tokens` left the two or three tokens of a three-character
 * answer. `separate`: the output figure is the visible answer only and the
 * thinking comes on top; no provider eXocortex talks to does this today, the
 * value exists so a dialect that does says so instead of being counted twice
 * or not at all.
 */
export type ReasoningTokenSemantics = 'included' | 'separate';

/** The figures `AiUsage` carries, before provider, model and timing are added. */
export interface CompletionTokenFigures {
  inputTokens: number;
  /** Everything the model generated, thinking included, as the provider bills it. */
  outputTokens: number;
  cachedInputTokens: number;
  /** The part of `outputTokens` that was thinking; null when the provider did not say. */
  reasoningTokens: number | null;
  /** Prompt tokens written into a cache on this call; null when the provider did not say. */
  cacheWriteTokens: number | null;
}

function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

/**
 * Reads the token figures of one completion.
 *
 * Output is always the whole of what was generated, so a run's output never
 * changes its meaning with the provider: for `separate` the thinking is added
 * to it, for `included` it is already there. A reasoning figure larger than
 * the output it is supposed to be part of cannot be read either way, so it is
 * reported as unknown rather than believed.
 */
export function readCompletionTokens(
  usage: CompletionUsage | undefined,
  semantics: ReasoningTokenSemantics = 'included',
): CompletionTokenFigures {
  const completion = countOrNull(usage?.completion_tokens) ?? 0;
  const reported = countOrNull(usage?.completion_tokens_details?.reasoning_tokens);
  const outputTokens =
    semantics === 'separate' && reported !== null ? completion + reported : completion;
  const reasoningTokens = reported !== null && reported <= outputTokens ? reported : null;
  return {
    inputTokens: countOrNull(usage?.prompt_tokens) ?? 0,
    outputTokens,
    cachedInputTokens: countOrNull(usage?.prompt_tokens_details?.cached_tokens) ?? 0,
    reasoningTokens,
    cacheWriteTokens:
      countOrNull(usage?.prompt_tokens_details?.cache_write_tokens) ??
      countOrNull(usage?.cache_creation_input_tokens),
  };
}
