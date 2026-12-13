import { type AiGenerateResult, type AiToolCall, type RoutingEndpoint } from '@exocortex/ai';
import {
  type AiRunDiagnosis,
  type AiUsage,
  type ProviderRoutingOverride,
} from '@exocortex/contracts';
import { type AiReasoningLevel as AiReasoningLevelPrisma } from '@exocortex/database';

/** Fields read directly from `ai_model` -- never imported from apps/api (rule 6/package boundaries). */
export interface ResolvedModelRow {
  id: string;
  slug: string;
  provider: string;
  contextWindowTokens: number;
  maxOutputTokens: number | null;
  supportsVision: boolean;
  supportsTools: boolean;
  reasoningLevels: readonly AiReasoningLevelPrisma[];
  /** Slug of the vision companion, or null when the model sees images itself or none is configured. */
  visionCompanionSlug: string | null;
  /**
   * Micro-USD per million tokens, as the registry has them. Null when this run
   * names a model the registry does not know: an unknown model has no price,
   * and guessing one would put invented money into the usage view (issue #10).
   */
  inputMicroUsdPerMTok: number | null;
  outputMicroUsdPerMTok: number | null;
  /**
   * The providers that serve this model, as the last endpoint sync saw them
   * (ADR-032). Empty for a model without a snapshot, which is what makes the
   * run fall back to letting OpenRouter route on its own.
   */
  endpoints: readonly RoutingEndpoint[];
  /** The model an alias currently resolves to, for drift detection. `null` for an ordinary model. */
  aliasTargetSlug: string | null;
  /** This model's override of `ai.providerRouting` (issue #135, ADR-063), `null` for none. */
  providerRouting: ProviderRoutingOverride | null;
}

/** Why a run ended without an answer. */
export interface RunFailure {
  /** English, for the log and the trace. */
  code: string;
  message: string;
  /**
   * The same thing said to the person, in detail (issue #118, ADR-059): a key
   * of the `diagnostics` namespace and its facts, rendered in each reader's
   * language (issue #98, ADR-062).
   *
   * Separate from `message` because the two have different readers: `message`
   * is a log line and stays English by rule 8, while this one is shown in the
   * panel, stored on the run and read back by `exo_ai_run_get`. Absent
   * wherever the code alone says everything there is to say.
   */
  diagnosis?: AiRunDiagnosis;
  /**
   * The upstream's HTTP status when the provider refused before answering,
   * which is what tells a refused key (401, 402) from an outage (issue #225).
   */
  status?: number;
}

/** What one exchange with the provider produced. */
export interface TurnResult {
  text: string;
  toolCalls: AiToolCall[];
  usage: AiUsage | null;
  failure: RunFailure | null;
  /**
   * Why the provider stopped. `'length'` means the output cap ended the turn,
   * which is the one case a finished-looking turn must never be mistaken for:
   * the text stops mid-sentence and a tool call stops mid-JSON.
   */
  finishReason: AiGenerateResult['finishReason'];
}

/**
 * Sums a figure a provider may leave out (issue #392). One turn that did not
 * report it makes the run's figure unknown: a sum over the turns that did
 * would read as the whole run's and be too small, and zero would claim that
 * nothing happened.
 */
function addReported(
  total: number | null | undefined,
  turn: number | null | undefined,
): number | null {
  if (total === null || total === undefined || turn === null || turn === undefined) return null;
  return total + turn;
}

/**
 * Adds one turn's usage to the run's running total.
 *
 * Costs are summed rather than replaced because a run is often several turns,
 * and a caller looking at `usage` wants what the whole answer cost, not what
 * its last exchange did.
 */
export function addUsage(total: AiUsage | null, turn: AiUsage): AiUsage {
  if (total === null) {
    return {
      ...turn,
      reasoningTokens: turn.reasoningTokens ?? null,
      cacheWriteTokens: turn.cacheWriteTokens ?? null,
    };
  }
  return {
    inputTokens: total.inputTokens + turn.inputTokens,
    outputTokens: total.outputTokens + turn.outputTokens,
    cachedInputTokens: total.cachedInputTokens + turn.cachedInputTokens,
    reasoningTokens: addReported(total.reasoningTokens, turn.reasoningTokens),
    cacheWriteTokens: addReported(total.cacheWriteTokens, turn.cacheWriteTokens),
    provider: turn.provider,
    servedBy: turn.servedBy ?? total.servedBy ?? null,
    model: turn.model,
    providerCostMicroUsd:
      total.providerCostMicroUsd === null && turn.providerCostMicroUsd === null
        ? null
        : (total.providerCostMicroUsd ?? 0) + (turn.providerCostMicroUsd ?? 0),
    durationMs: total.durationMs + turn.durationMs,
  };
}
