import { type AiProvider, equivalentModel, type FallbackStep } from '@exocortex/ai';
import { type StoredAiConnection } from '@exocortex/auth';
import {
  type InferencePrincipal,
  type InferencePurpose,
  planPersonalFallbacks,
  type ProviderAllowlist,
  resolveInferenceConnection,
} from '@exocortex/contracts';

import {
  type AiConnectionSecrets,
  type ChosenConnection,
  type FallbackStepSkip,
  type RunIdentity,
  WorkspaceKeyUnreadableError,
} from './ai-key';

/**
 * A person's own connections and their order, as one call reads them (issue
 * #406, stages 2 and 4), and the fallback steps built from them. Split from
 * `run-provider.ts`, which decides who pays; this file builds the chain of a
 * person's own connections that may step in.
 */

export interface PersonalConnections {
  own: StoredAiConnection[];
  route: string[];
  /**
   * The providers the person and the workspace allow (issue #406, stage 4):
   * a fallback or a companion on a provider either refuses is skipped. The
   * resolver asks again on every call it makes.
   */
  allowlist: ProviderAllowlist;
}

/** The person's own fallbacks for a run on their own connection, ready to be chained. */
export function personalFallbacks(input: {
  principal: InferencePrincipal;
  purpose: InferencePurpose;
  workspaceId: string;
  primary: ChosenConnection;
  personal: PersonalConnections;
  runProvider: string;
  runModel: string;
  identity: RunIdentity | undefined;
  secrets: AiConnectionSecrets;
  connectionProvider: (connection: StoredAiConnection, apiKey: string) => AiProvider;
}): {
  steps: FallbackStep[];
  stepInfo: { connectionId: string; provider: string; model: string }[];
  skipped: { connectionId: string; reason: FallbackStepSkip }[];
} {
  const { principal, purpose, workspaceId, personal, runProvider, runModel, secrets, identity } =
    input;
  // The person's own order for what happens when their connection refuses
  // before its answer began (Johanna's decision, 2026-12-16): only their
  // own connections, in their order, never the workspace's or the
  // deployment's, and `ai.subscriptionFallback` does not apply.
  const plan = planPersonalFallbacks({
    principal,
    purpose,
    primary: input.primary,
    route: personal.route,
    candidates: personal.own,
    allowlist: personal.allowlist,
  });
  const skipped: { connectionId: string; reason: FallbackStepSkip }[] = [...plan.skipped];
  const steps: FallbackStep[] = [];
  const stepInfo: { connectionId: string; provider: string; model: string }[] = [];
  for (const candidate of plan.fallbacks) {
    // Asked again by id, the way every other connection is chosen: the
    // plan is the person's order, the resolver is the rule.
    const check = resolveInferenceConnection({
      request: {
        principal,
        workspaceId,
        purpose,
        provider: candidate.provider,
        connectionId: candidate.id,
      },
      candidates: personal.own,
      allowlist: personal.allowlist,
    });
    if (!check.ok || check.scope !== 'USER') {
      skipped.push({ connectionId: candidate.id, reason: 'not_found' });
      continue;
    }
    const model = equivalentModel({
      model: runModel,
      fromProvider: runProvider,
      toProvider: candidate.provider,
    });
    if (model === null) {
      skipped.push({ connectionId: candidate.id, reason: 'no_equivalent_model' });
      continue;
    }
    let apiKey: string;
    try {
      apiKey = secrets.read(candidate, { workspaceId });
    } catch (error: unknown) {
      if (!(error instanceof WorkspaceKeyUnreadableError)) throw error;
      skipped.push({ connectionId: candidate.id, reason: 'unreadable' });
      continue;
    }
    const chosen: ChosenConnection = {
      id: candidate.id,
      scope: 'USER',
      provider: candidate.provider,
      ownerUserId: candidate.ownerUserId,
      reason: 'explicit',
    };
    const fromProvider = stepInfo.at(-1)?.provider ?? runProvider;
    steps.push({
      provider: input.connectionProvider(candidate, apiKey),
      model,
      onFellBack: ({ status }) => {
        secrets.touch(candidate);
        identity?.onFallback?.({ connection: chosen, fromProvider, status, model });
      },
    });
    stepInfo.push({ connectionId: candidate.id, provider: candidate.provider, model });
  }
  return { steps, stepInfo, skipped };
}
