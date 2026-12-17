import {
  type AiOpsObserver,
  type AiProvider,
  createAiProvider,
  createPresetProvider,
  createPresetProviderWithFallback,
  equivalentModel,
  type FallbackStep,
  isProviderPresetId,
  type ProviderPresetId,
  routeByModelWithKeys,
  withFallbackChain,
  withFixedModel,
} from '@exocortex/ai';
import {
  loadAiConnectionRoute,
  loadUserAiConnections,
  type StoredAiConnection,
} from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import {
  type AiConnectionScope,
  INFERENCE_POLICIES,
  type InferencePrincipal,
  type InferencePurpose,
  isAiConnectionProvider,
  planCompanionConnection,
  planPersonalFallbacks,
  type ProviderRouting,
  resolveInferenceConnection,
  routeConnectionFor,
  sharedInferencePolicy,
} from '@exocortex/contracts';
import { type OpsRecorder, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import {
  AiConnectionRefusedError,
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
 *
 * Since stage 3 a run's companions follow the run's payer
 * (`planCompanionConnection`): a run on a person's own connection has them
 * paid by that connection or the next one of theirs that can, or leaves them
 * out; a run a workspace or the deployment pays has them paid there too.
 * Background work resolves through the same resolver, as `system`.
 */

/**
 * What a person's own connection tells the admins: nothing about their plan,
 * their fallbacks or what their account's own restrictions refuse (ADR-111);
 * a model refused there says nothing about the deployment's. Whether a model
 * answered still counts, because that is about the model, not the person.
 */
function personalOps(ops: OpsRecorder): AiOpsObserver {
  return {
    modelNotCovered: () => undefined,
    fellBack: () => undefined,
    modelUnavailable: () => undefined,
    modelAnswered: (event) => ops.modelAnswered(event),
  };
}

/** The deployment's own OpenRouter settings with one API key swapped in. */
export function providerWithKey(
  env: WorkerEnv,
  logger: Logger,
  apiKey: string,
  providerRoutingFor: (model: string) => Promise<ProviderRouting>,
  ops: AiOpsObserver,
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

/** What a companion that draws or describes pictures is paid with, or `null` when it is left out. */
export type CompanionKeyResolver = (
  workspaceId: string,
  input: {
    purpose: InferencePurpose;
    principal: InferencePrincipal;
    /** Narrower than the purpose's policy: a picture nobody asked for in person. */
    policy?: readonly AiConnectionScope[];
    /** The run the companion belongs to; a personal run's companion never reaches a shared key. */
    anchorRunId?: string | null;
  },
) => Promise<ResolvedAiKey | null>;

/** A provider for background work: every request resolved again, as `system` unless named. */
export type BackgroundProviderFactory = (
  purpose: InferencePurpose,
  scope?: {
    workspaceId?: string | null;
    principal?: InferencePrincipal;
    policy?: readonly AiConnectionScope[];
  },
) => AiProvider;

interface RunProvidersInput {
  prisma: PrismaClient;
  env: WorkerEnv;
  logger: Logger;
  ops: OpsRecorder;
  providerRoutingFor: (model: string) => Promise<ProviderRouting>;
  deploymentOpenRouter: AiProvider;
  fallbackEnabled: () => Promise<boolean>;
}

type ProviderForFn = (
  workspaceId: string,
  providerId: string | undefined,
  purpose: InferencePurpose,
  identity?: RunIdentity,
) => Promise<ResolvedRunProvider>;

/** One call's request as `providerFor` sees it, once the person's connections are read. */
interface CallScope {
  workspaceId: string;
  purpose: InferencePurpose;
  principal: InferencePrincipal;
  policy: readonly AiConnectionScope[];
  runProvider: string;
  identity: RunIdentity | undefined;
  personal: PersonalConnections | null;
}

/**
 * Every provider a call can be paid with, built per call from the connection
 * the resolver chose (issue #406). A class so that each decision is a method
 * of its own: who pays the call, who pays its companions, which of the
 * person's connections steps in, and what background work runs on.
 */
class RunProviders {
  readonly aiKeyFor: AiKeyResolver;
  private readonly secrets: AiConnectionSecrets;
  /** What a person's own connection tells the admins: nothing about their plan or fallbacks. */
  private readonly ownOps: AiOpsObserver;

  constructor(private readonly input: RunProvidersInput) {
    const { prisma, env, logger } = input;
    this.secrets = createAiConnectionSecrets({ prisma, env, logger });
    this.aiKeyFor = createAiKeyResolver({ prisma, env, logger, secrets: this.secrets });
    this.ownOps = personalOps(input.ops);
  }

  private withKey(apiKey: string, ops: AiOpsObserver): AiProvider {
    const { env, logger, providerRoutingFor } = this.input;
    return providerWithKey(env, logger, apiKey, providerRoutingFor, ops);
  }

  private openRouterWith(key: ResolvedAiKey): AiProvider {
    return key.usedOwnKey
      ? this.withKey(key.apiKey, this.input.ops)
      : this.input.deploymentOpenRouter;
  }

  /**
   * A workspace's or the deployment's subscription keeps ADR-083's opt-in
   * fallback to the OpenRouter key of the same payer. A person's own
   * subscription never takes it: only the person's own order steps in.
   */
  private presetProviderFor(
    presetId: ProviderPresetId,
    key: ResolvedAiKey,
    fallback: AiProvider,
  ): AiProvider | Promise<AiProvider> {
    const { env, logger, fallbackEnabled, ops } = this.input;
    if (key.connection?.scope === 'USER') {
      return createPresetProvider({
        presetId,
        apiKey: key.apiKey,
        logger,
        appUrl: env.APP_URL,
        ops: this.ownOps,
      });
    }
    return createPresetProviderWithFallback({
      presetId,
      apiKey: key.apiKey,
      fallback,
      fallbackEnabled,
      logger,
      appUrl: env.APP_URL,
      ops,
    });
  }

  /** A person's own connection, built for one call. */
  readonly connectionProvider = (connection: StoredAiConnection, apiKey: string): AiProvider =>
    isProviderPresetId(connection.provider)
      ? createPresetProvider({
          presetId: connection.provider,
          apiKey,
          logger: this.input.logger,
          appUrl: this.input.env.APP_URL,
          ops: this.ownOps,
        })
      : this.withKey(apiKey, this.ownOps);

  private async loadPersonal(userId: string): Promise<PersonalConnections> {
    return {
      own: await loadUserAiConnections(this.input.prisma, userId),
      route: await loadAiConnectionRoute(this.input.prisma, userId, 'chat'),
    };
  }

  /**
   * The OpenRouter key a run on the person's own connection pays its
   * companions with: the next of the person's connections that is OpenRouter,
   * or none (issue #406, stage 3). A companion that cannot be paid is left
   * out; it never stops the run.
   */
  private async ownCompanionKey(request: {
    workspaceId: string;
    purpose: InferencePurpose;
    principal: InferencePrincipal;
    primary: ChosenConnection;
    personal: PersonalConnections;
  }): Promise<ResolvedAiKey | null> {
    const plan = planCompanionConnection({
      principal: request.principal,
      purpose: request.purpose,
      anchor: request.primary,
      route: request.personal.route,
      candidates: request.personal.own,
      serves: (candidate) => candidate.provider === 'openrouter',
    });
    if (plan.kind !== 'connection') return null;
    try {
      return await this.aiKeyFor(request.workspaceId, {
        purpose: request.purpose,
        provider: 'openrouter',
        principal: request.principal,
        connectionId: plan.connection.id,
        policy: ['USER'],
      });
    } catch (error: unknown) {
      if (!(
        error instanceof AiConnectionRefusedError || error instanceof WorkspaceKeyUnreadableError
      )) {
        throw error;
      }
      this.input.logger.warn('A companion of a personal run is left out: no own connection pays', {
        purpose: request.purpose,
        reason: error.message,
      });
      return null;
    }
  }

  /**
   * A companion purpose whose own connection refused (switched off, not
   * released for it): the next connection in the person's order that serves
   * an equivalent model steps in, or nothing does (issue #406, stage 3).
   */
  private async companionStandIn(
    scope: CallScope & { personal: PersonalConnections },
    principal: InferencePrincipal & { kind: 'user' },
    refused: AiConnectionRefusedError,
    runModel: string,
  ): Promise<ResolvedRunProvider | null> {
    const modelOn = (provider: string): string | null =>
      equivalentModel({ model: runModel, fromProvider: scope.runProvider, toProvider: provider });
    const plan = planCompanionConnection({
      principal,
      purpose: scope.purpose,
      anchor: { id: refused.connectionId ?? '', scope: 'USER', ownerUserId: principal.userId },
      route: scope.personal.route,
      candidates: scope.personal.own,
      serves: (candidate) => modelOn(candidate.provider) !== null,
    });
    const model = plan.kind === 'connection' ? modelOn(plan.connection.provider) : null;
    if (plan.kind !== 'connection' || model === null) return null;
    const key = await this.aiKeyFor(scope.workspaceId, {
      purpose: scope.purpose,
      provider: isAiConnectionProvider(plan.connection.provider)
        ? plan.connection.provider
        : 'openrouter',
      principal,
      connectionId: plan.connection.id,
      policy: ['USER'],
    });
    const primary = key.connection;
    if (primary === undefined) return null;
    const provider = withFixedModel(this.connectionProvider(plan.connection, key.apiKey), model);
    const onOpenRouter = plan.connection.provider === 'openrouter';
    const companion = onOpenRouter
      ? key
      : await this.ownCompanionKey({ ...scope, principal, primary });
    if (companion === null) {
      return { provider, key: { apiKey: '', usedOwnKey: true, connection: primary }, primary };
    }
    const openRouter = onOpenRouter ? provider : this.withKey(companion.apiKey, this.ownOps);
    return { provider, key: companion, openRouter, primary };
  }

  /**
   * The connection that pays for the call itself. An unreadable or refused
   * one stops it before anything is sent (ADR-091, ADR-129); for a companion
   * purpose the person's next connection may stand in instead.
   */
  private async primaryKey(
    scope: CallScope,
  ): Promise<{ key: ResolvedAiKey } | { standIn: ResolvedRunProvider }> {
    const { personal, identity, runProvider, principal } = scope;
    // The connection named for the call's provider: the run's pin (kept even
    // when the connection is gone, so a deleted one refuses rather than moving
    // on), else the person's order.
    const pinned = identity?.connectionId ?? null;
    const explicit =
      personal === null
        ? null
        : (pinned ??
          routeConnectionFor({
            route: personal.route,
            candidates: personal.own,
            provider: runProvider,
          }));
    try {
      const key = await this.aiKeyFor(scope.workspaceId, {
        purpose: scope.purpose,
        provider: isAiConnectionProvider(runProvider) ? runProvider : 'openrouter',
        principal,
        connectionId: explicit,
        policy: scope.policy,
      });
      return { key };
    } catch (error: unknown) {
      const runModel = identity?.model;
      if (
        scope.purpose === 'chat' ||
        personal === null ||
        principal.kind !== 'user' ||
        runModel === undefined ||
        !(error instanceof AiConnectionRefusedError) ||
        error.scope !== 'USER'
      ) {
        throw error;
      }
      const standIn = await this.companionStandIn(
        { ...scope, personal },
        principal,
        error,
        runModel,
      );
      if (standIn === null) throw error;
      return { standIn };
    }
  }

  /** A workspace or the deployment pays: the companions go there too, never to the person's key. */
  private async sharedRun(
    scope: CallScope,
    primaryKey: ResolvedAiKey,
  ): Promise<ResolvedRunProvider> {
    const { runProvider } = scope;
    const preset = isProviderPresetId(runProvider) ? runProvider : null;
    const key =
      preset === null
        ? primaryKey
        : await this.aiKeyFor(scope.workspaceId, {
            purpose: scope.purpose,
            principal: scope.principal,
            policy: sharedInferencePolicy(scope.policy),
          });
    const openRouter = this.openRouterWith(key);
    const provider =
      preset === null ? openRouter : await this.presetProviderFor(preset, primaryKey, openRouter);
    const primary = primaryKey.connection;
    return { provider, key, openRouter, ...(primary === undefined ? {} : { primary }) };
  }

  /** The person's own connection pays: its companions are theirs too, or left out. */
  private async personalRun(
    scope: CallScope & { personal: PersonalConnections },
    primaryKey: ResolvedAiKey,
    primary: ChosenConnection,
  ): Promise<ResolvedRunProvider> {
    const { runProvider, personal, identity } = scope;
    const preset = isProviderPresetId(runProvider) ? runProvider : null;
    const primaryProvider =
      preset === null
        ? this.withKey(primaryKey.apiKey, this.ownOps)
        : await this.presetProviderFor(preset, primaryKey, this.input.deploymentOpenRouter);
    const onOpenRouter = runProvider === 'openrouter';
    const companion = onOpenRouter
      ? primaryKey
      : await this.ownCompanionKey({ ...scope, primary, personal });
    const key: ResolvedAiKey = companion ?? { apiKey: '', usedOwnKey: true, connection: primary };
    let openRouter: AiProvider | undefined;
    if (companion !== null) {
      openRouter = onOpenRouter ? primaryProvider : this.withKey(companion.apiKey, this.ownOps);
    }

    const runModel = identity?.model;
    const chain =
      runModel === undefined
        ? { steps: [], stepInfo: [], skipped: [] }
        : personalFallbacks({
            principal: scope.principal,
            purpose: scope.purpose,
            workspaceId: scope.workspaceId,
            primary,
            personal,
            runProvider,
            runModel,
            identity,
            secrets: this.secrets,
            connectionProvider: this.connectionProvider,
          });
    return {
      provider:
        runModel === undefined
          ? primaryProvider
          : // No `ops`: a person falling back between their own connections is
            // their business, not an operational event for the admins (ADR-111).
            withFallbackChain(primaryProvider, runModel, chain.steps, {
              logger: this.input.logger,
            }),
      key,
      ...(openRouter === undefined ? {} : { openRouter }),
      primary,
      fallbacks: {
        steps: chain.stepInfo,
        skipped: chain.skipped,
        ordered: personal.route.length > 0,
      },
    };
  }

  readonly providerFor: ProviderForFn = async (workspaceId, providerId, purpose, identity) => {
    const principal: InferencePrincipal = identity?.principal ?? { kind: 'unattributed' };
    const policy = identity?.policy ?? INFERENCE_POLICIES[purpose];
    // The person's own connections and their order, read once per call and
    // only for a call a person's connection may pay for (issue #406).
    const personal =
      principal.kind === 'user' && policy.includes('USER')
        ? await this.loadPersonal(principal.userId)
        : null;
    const scope: CallScope = {
      workspaceId,
      purpose,
      principal,
      policy,
      runProvider: providerId ?? 'openrouter',
      identity,
      personal,
    };
    const chosen = await this.primaryKey(scope);
    if ('standIn' in chosen) return chosen.standIn;
    const primary = chosen.key.connection;
    if (primary?.scope !== 'USER' || personal === null) return this.sharedRun(scope, chosen.key);
    return this.personalRun({ ...scope, personal }, chosen.key, primary);
  };

  readonly companionKeyFor: CompanionKeyResolver = async (workspaceId, request) => {
    const policy = request.policy ?? INFERENCE_POLICIES[request.purpose];
    const { principal } = request;
    if (principal.kind !== 'user' || !policy.includes('USER')) {
      return this.aiKeyFor(workspaceId, { purpose: request.purpose, principal, policy });
    }
    const personal = await this.loadPersonal(principal.userId);
    // A companion of a run the person's own connection pays: their own
    // OpenRouter connection or nothing, never a workspace's or the deployment's.
    const anchorRunId = request.anchorRunId ?? null;
    const run =
      anchorRunId === null
        ? null
        : await this.input.prisma.aiRun.findUnique({
            where: { id: anchorRunId },
            select: { connectionId: true, createdById: true },
          });
    const personalRun =
      run !== null && run.connectionId !== null && run.createdById === principal.userId;
    try {
      return await this.aiKeyFor(workspaceId, {
        purpose: request.purpose,
        principal,
        connectionId: routeConnectionFor({
          route: personal.route,
          candidates: personal.own,
          provider: 'openrouter',
        }),
        policy: personalRun ? ['USER'] : policy,
      });
    } catch (error: unknown) {
      if (!personalRun || !(error instanceof AiConnectionRefusedError)) throw error;
      this.input.logger.info('A picture for a personal run is left out: no own connection', {
        purpose: request.purpose,
        code: error.code,
      });
      return null;
    }
  };

  /**
   * Background work (issue #406, stage 3): every request resolved again
   * through the same resolver, as `system` on the deployment's connection
   * unless the caller names a person and a policy (an automation in its
   * owner's personal workspace).
   */
  readonly backgroundProvider: BackgroundProviderFactory = (purpose, scope = {}) => {
    const { prisma, env, logger, ops, deploymentOpenRouter, fallbackEnabled } = this.input;
    const principal = scope.principal ?? { kind: 'system' };
    const policy = scope.policy ?? INFERENCE_POLICIES[purpose];
    const workspaceId = scope.workspaceId ?? null;
    return routeByModelWithKeys({
      base: deploymentOpenRouter,
      providerOf: async (slug) =>
        (await prisma.aiModel.findUnique({ where: { slug }, select: { provider: true } }))
          ?.provider ?? null,
      keyFor: async (provider) => {
        const personal =
          principal.kind === 'user' && policy.includes('USER')
            ? await this.loadPersonal(principal.userId)
            : null;
        const key = await this.aiKeyFor(workspaceId, {
          purpose,
          provider: isAiConnectionProvider(provider) ? provider : 'openrouter',
          principal,
          connectionId:
            personal === null
              ? null
              : routeConnectionFor({ route: personal.route, candidates: personal.own, provider }),
          policy,
        });
        return { apiKey: key.apiKey, personal: key.connection?.scope === 'USER' };
      },
      openRouterFor: (apiKey, personal) => {
        if (personal) return this.withKey(apiKey, this.ownOps);
        return apiKey === (env.OPENROUTER_API_KEY ?? '')
          ? deploymentOpenRouter
          : this.withKey(apiKey, ops);
      },
      fallbackEnabled,
      logger,
      appUrl: env.APP_URL,
      ops,
    });
  };
}

export function createRunProviders(input: RunProvidersInput): {
  aiKeyFor: AiKeyResolver;
  providerFor: ProviderForFn;
  companionKeyFor: CompanionKeyResolver;
  backgroundProvider: BackgroundProviderFactory;
} {
  const providers = new RunProviders(input);
  return {
    aiKeyFor: providers.aiKeyFor,
    providerFor: providers.providerFor,
    companionKeyFor: providers.companionKeyFor,
    backgroundProvider: providers.backgroundProvider,
  };
}
