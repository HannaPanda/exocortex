import {
  type AiProvider,
  createAiProvider,
  createPresetProvider,
  createPresetProviderWithFallback,
  equivalentModel,
  type FallbackStep,
  isProviderPresetId,
  type ProviderPresetId,
  withFallbackChain,
} from '@exocortex/ai';
import {
  loadAiConnectionRoute,
  loadUserAiConnections,
  type StoredAiConnection,
} from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import {
  type InferencePrincipal,
  type InferencePurpose,
  planPersonalFallbacks,
  type ProviderRouting,
  resolveInferenceConnection,
  routeConnectionFor,
} from '@exocortex/contracts';
import { type OpsRecorder, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import {
  type AiConnectionSecrets,
  type AiKeyResolver,
  type ChosenConnection,
  createAiConnectionSecrets,
  createAiKeyResolver,
  type FallbackStepSkip,
  type ResolvedAiKey,
  type ResolvedRunProvider,
  type RunIdentity,
  WorkspaceKeyUnreadableError,
} from './ai-key';

/**
 * Which provider a run talks to and whose key pays (issue #52, #187, #406).
 *
 * Built once at boot, asked once per run. A run acts for the person who asked
 * for it: their own connection pays when they have one for the model's
 * provider, the workspace's or the deployment's otherwise (ADR-129). A
 * person's own connection never takes ADR-083's subscription fallback; only
 * the order they set steps in for it, connection by connection.
 */

/** The deployment's own OpenRouter settings with one API key swapped in. */
export function providerWithKey(
  env: WorkerEnv,
  logger: Logger,
  apiKey: string,
  providerRoutingFor: (model: string) => Promise<ProviderRouting>,
  ops: OpsRecorder,
): AiProvider {
  return createAiProvider({
    providerId: env.AI_PROVIDER,
    logger,
    appUrl: env.APP_URL,
    ops,
    openRouter: {
      apiKey,
      baseUrl: env.OPENROUTER_BASE_URL,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL,
    },
    providerRoutingFor,
  });
}

interface PersonalConnections {
  own: StoredAiConnection[];
  route: string[];
}

/** The person's own fallbacks for a run on their own connection, ready to be chained. */
function personalFallbacks(input: {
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

export function createRunProviders(input: {
  prisma: PrismaClient;
  env: WorkerEnv;
  logger: Logger;
  ops: OpsRecorder;
  providerRoutingFor: (model: string) => Promise<ProviderRouting>;
  deploymentOpenRouter: AiProvider;
  fallbackEnabled: () => Promise<boolean>;
}): {
  aiKeyFor: AiKeyResolver;
  providerFor: (
    workspaceId: string,
    providerId: string | undefined,
    purpose: InferencePurpose,
    identity?: RunIdentity,
  ) => Promise<ResolvedRunProvider>;
} {
  const { prisma, env, logger, ops, providerRoutingFor, deploymentOpenRouter, fallbackEnabled } =
    input;
  const secrets = createAiConnectionSecrets({ prisma, env, logger });
  const aiKeyFor: AiKeyResolver = createAiKeyResolver({ prisma, env, logger, secrets });
  const openRouterWith = (key: ResolvedAiKey): AiProvider =>
    key.usedOwnKey
      ? providerWithKey(env, logger, key.apiKey, providerRoutingFor, ops)
      : deploymentOpenRouter;
  // The preset's key comes from the same resolver as the workspace's, so a
  // subscription run is paid for by the connection the policy names (issue
  // #406): the deployment's `cline` connection, which reads `CLINE_API_KEY`
  // exactly as `presetKeys` did, or a person's own. The boot-time `provider`
  // above still reads `presetKeys` directly; moving the background jobs is
  // stage 3. A person's own subscription never takes ADR-083's fallback to
  // the workspace's or deployment's OpenRouter: only the person's own order
  // steps in for it (below).
  const presetProviderFor = (
    presetId: ProviderPresetId,
    key: ResolvedAiKey,
    fallback: AiProvider,
  ): Promise<AiProvider> | AiProvider =>
    key.connection?.scope === 'USER'
      ? createPresetProvider({ presetId, apiKey: key.apiKey, logger, appUrl: env.APP_URL, ops })
      : createPresetProviderWithFallback({
          presetId,
          apiKey: key.apiKey,
          fallback,
          fallbackEnabled,
          logger,
          appUrl: env.APP_URL,
          ops,
        });
  const connectionProvider = (connection: StoredAiConnection, apiKey: string): AiProvider =>
    isProviderPresetId(connection.provider)
      ? createPresetProvider({
          presetId: connection.provider,
          apiKey,
          logger,
          appUrl: env.APP_URL,
          ops,
        })
      : providerWithKey(env, logger, apiKey, providerRoutingFor, ops);

  const providerFor = async (
    workspaceId: string,
    providerId: string | undefined,
    purpose: InferencePurpose,
    identity?: RunIdentity,
  ): Promise<ResolvedRunProvider> => {
    const principal: InferencePrincipal = identity?.principal ?? { kind: 'unattributed' };
    const runProvider = providerId ?? 'openrouter';
    // The person's own connections and their order, read once per run and
    // only for a purpose a person's connection may serve (issue #406).
    const personal =
      principal.kind === 'user' && purpose === 'chat'
        ? {
            own: await loadUserAiConnections(prisma, principal.userId),
            route: await loadAiConnectionRoute(prisma, principal.userId, 'chat'),
          }
        : null;
    // The connection named for a provider: the run's pin for its own
    // provider (kept even when the connection is gone, so a deleted one
    // refuses rather than moving on), else the person's order.
    const explicitFor = (provider: string): string | null => {
      if (personal === null) return null;
      const pinned = identity?.connectionId ?? null;
      if (pinned !== null && provider === runProvider) return pinned;
      return routeConnectionFor({ route: personal.route, candidates: personal.own, provider });
    };

    // The OpenRouter key first, even for a preset run: it pays for the
    // run's companions and the subscription fallback, and an unreadable one
    // refuses the run before anything is sent (ADR-091).
    const key = await aiKeyFor(workspaceId, {
      purpose,
      principal,
      connectionId: explicitFor('openrouter'),
    });
    const openRouter = openRouterWith(key);
    let primaryKey = key;
    let primaryProvider = openRouter;
    if (isProviderPresetId(runProvider)) {
      primaryKey = await aiKeyFor(workspaceId, {
        purpose,
        provider: runProvider,
        principal,
        connectionId: explicitFor(runProvider),
      });
      primaryProvider = await presetProviderFor(runProvider, primaryKey, openRouter);
    }

    const primary = primaryKey.connection;
    if (personal === null || primary === undefined || primary.scope !== 'USER') {
      return {
        provider: primaryProvider,
        key,
        openRouter,
        ...(primary === undefined ? {} : { primary }),
      };
    }

    const runModel = identity?.model;
    const chain =
      runModel === undefined
        ? { steps: [], stepInfo: [], skipped: [] }
        : personalFallbacks({
            principal,
            purpose,
            workspaceId,
            primary,
            personal,
            runProvider,
            runModel,
            identity,
            secrets,
            connectionProvider,
          });
    return {
      provider:
        runModel === undefined
          ? primaryProvider
          : // No `ops`: a person falling back between their own connections is
            // their business, not an operational event for the admins (ADR-111).
            withFallbackChain(primaryProvider, runModel, chain.steps, { logger }),
      key,
      openRouter,
      primary,
      fallbacks: {
        steps: chain.stepInfo,
        skipped: chain.skipped,
        ordered: personal.route.length > 0,
      },
    };
  };

  return { aiKeyFor, providerFor };
}
