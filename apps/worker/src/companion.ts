import { type AiProvider, chargedProvider } from '@exocortex/ai';
import { type AiSidePurpose, type InferencePurpose } from '@exocortex/contracts';
import { type AiSideCharge } from '@exocortex/database';

import {
  AiConnectionRefusedError,
  billingOf,
  needsOwnKey,
  type ResolvedRunProvider,
  type RunBilling,
  type RunIdentity,
  WorkspaceKeyUnreadableError,
} from './ai-key';

/**
 * The provider resolution a companion call asks for, the same one a run
 * asks for (ADR-090, ADR-091, ADR-129).
 */
export type CompanionProviderFor = (
  workspaceId: string,
  providerId: string | undefined,
  purpose: InferencePurpose,
  identity?: RunIdentity,
) => Promise<Pick<ResolvedRunProvider, 'provider' | 'key' | 'openRouter' | 'primary'>>;

export type CompanionChoice =
  | { ok: true; provider: AiProvider; model: string; billing: RunBilling | null }
  /**
   * `refused`: no connection may pay for it; the caller degrades rather than
   * failing loudly. `own_key_required`: only the deployment's could, and it may
   * not (issue #418).
   */
  | { ok: false; reason: 'key_unreadable' | 'own_key_required' | 'refused' };

/** Why a companion was left out, as the person who asked is told. */
export function companionFailure(
  reason: Extract<CompanionChoice, { ok: false }>['reason'],
): 'key_unreadable' | 'own_key_required' | 'provider_failed' {
  return reason === 'refused' ? 'provider_failed' : reason;
}

/**
 * Who answers a companion of a person's chat: a title, a page symbol, the
 * search's short answer, a compaction somebody asked for (issue #406, stage
 * 3; Johanna's decision of 2026-12-17).
 *
 * The call acts for the person who asked, so it is paid like the chat they
 * would send next: their own connection for the model's provider when they
 * have one, the workspace's or the deployment's otherwise. The small model
 * configured for summaries (`ai.compactionModelSlug`, an OpenRouter slug)
 * answers when somebody may pay for OpenRouter; on a person's own
 * subscription with no OpenRouter connection of theirs, the run's own model
 * answers instead, never a workspace's or the deployment's key. When no
 * connection may pay at all, the caller leaves the companion out: a failed
 * companion never stops anything else.
 */
export async function chooseCompanion(input: {
  providerFor: CompanionProviderFor;
  workspaceId: string;
  purpose: InferencePurpose;
  userId: string;
  /** The model the person's next message would run on, and its provider. */
  provider: string;
  model: string;
  /** `ai.compactionModelSlug`. */
  smallModel: string | null;
}): Promise<CompanionChoice> {
  let resolved: Awaited<ReturnType<CompanionProviderFor>>;
  try {
    resolved = await input.providerFor(input.workspaceId, input.provider, input.purpose, {
      principal: { kind: 'user', userId: input.userId },
      model: input.model,
    });
  } catch (error: unknown) {
    if (error instanceof WorkspaceKeyUnreadableError)
      return { ok: false, reason: 'key_unreadable' };
    if (needsOwnKey(error)) return { ok: false, reason: 'own_key_required' };
    if (error instanceof AiConnectionRefusedError) return { ok: false, reason: 'refused' };
    throw error;
  }
  if (input.smallModel !== null && resolved.openRouter !== undefined) {
    return {
      ok: true,
      provider: resolved.openRouter,
      model: input.smallModel,
      // The small model is OpenRouter's, paid by whoever pays the companions.
      billing: billingOf(resolved.key.connection),
    };
  }
  return {
    ok: true,
    provider: resolved.provider,
    model: input.model,
    // Whoever pays the model's own provider (issue #406, stage 4): the
    // connection itself, so a subscription the deployment holds is recorded
    // as the deployment's, whatever key the workspace brought.
    billing: billingOf(resolved.primary ?? resolved.key.connection),
  };
}

/** The companion's provider, its calls counted beside the runs when it writes no row (issue #462). */
export function countedCompanion(
  companion: Extract<CompanionChoice, { ok: true }>,
  purpose: AiSidePurpose,
  charge: AiSideCharge | undefined,
): AiProvider {
  if (charge === undefined) return companion.provider;
  const ownKey = companion.billing !== null && companion.billing.scope !== 'SYSTEM';
  return chargedProvider(companion.provider, charge(purpose, ownKey));
}
