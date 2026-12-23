import { type AiUsage } from '@exocortex/contracts';

import { type DecisionProvider } from './decision-provider';
import { type EmbeddingProvider } from './embedding-provider';
import { type AiProvider } from './provider';

/** What one call used, as its provider reported it. */
export interface AiCharge {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number | null;
}

/** Told once per answered call. Must not throw and is never awaited. */
export type OnCharge = (charge: AiCharge) => void;

/**
 * Wrappers for the calls no run accounts for (issue #462, ADR-153): the same
 * provider, telling somebody what each answer used. A call that failed used
 * nothing anybody reported.
 */
export function chargedProvider(provider: AiProvider, onCharge: OnCharge): AiProvider {
  const charge = (model: string | undefined, usage: AiUsage): void =>
    onCharge({
      model: model ?? usage.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costMicroUsd: usage.providerCostMicroUsd,
    });
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    async generate(request) {
      const result = await provider.generate(request);
      charge(request.model, result.usage);
      return result;
    },
    async *stream(request) {
      for await (const event of provider.stream(request)) {
        if (event.type === 'usage') charge(request.model, event.usage);
        yield event;
      }
    },
  };
}

export function chargedDecisions(provider: DecisionProvider, onCharge: OnCharge): DecisionProvider {
  return {
    id: provider.id,
    async decide(request) {
      const result = await provider.decide(request);
      onCharge({
        model: request.model,
        inputTokens: result.inputTokens,
        outputTokens: 0,
        costMicroUsd: result.costMicroUsd,
      });
      return result;
    },
  };
}

/** Null, where a deployment has no provider, stays null. */
export function chargedEmbeddings(
  provider: EmbeddingProvider,
  onCharge: OnCharge,
): EmbeddingProvider;
export function chargedEmbeddings(
  provider: EmbeddingProvider | null,
  onCharge: OnCharge,
): EmbeddingProvider | null;
export function chargedEmbeddings(
  provider: EmbeddingProvider | null,
  onCharge: OnCharge,
): EmbeddingProvider | null {
  if (provider === null) return null;
  return {
    id: provider.id,
    async embed(request) {
      const result = await provider.embed(request);
      onCharge({
        model: request.model,
        inputTokens: result.totalTokens,
        outputTokens: 0,
        costMicroUsd: result.costMicroUsd,
      });
      return result;
    },
  };
}
