import {
  type AiProvider,
  chargedProvider,
  type DecisionProvider,
  estimateTokens,
  type OnCharge,
  type VisionPreprocessor,
  withFixedModel,
} from '@exocortex/ai';
import {
  type AiMessage,
  type AiWriteMode,
  deriveAiRunTimeouts,
  type InferencePurpose,
  type ProviderRoutingOverride,
  QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import {
  type AiRun,
  type AiSideCharge,
  type PrismaClient,
  type SearchAdapter,
  type ToolUsageTally,
} from '@exocortex/database';
import { currentTraceIds, withSpan } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext, type QueueRegistry, type RedisEventBus } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import {
  billingColumns,
  type ResolvedRunProvider,
  type RunBilling,
  type RunIdentity,
} from '../ai-key';
import { compactIfNeeded } from '../compaction';
import { type ExternalToolLoader } from '../external-mcp-tools';
import { resolveOpenPageReach } from '../open-page';
import { type ToolImageDescriber } from '../tool-images';
import { type ToolRunnerFactory } from '../tool-runner';

import { admitRun, refuseRun } from './ai-run/admission';
import {
  profileColumns,
  profileLimits,
  profileMessage,
  resolveRunProfile,
  type RunProfile,
} from './ai-run/agent-profile';
import { noteForeignBeforeFirstTurn } from './ai-run/carried-foreign';
import { type ChatImagePixels, type RunPromptMessage } from './ai-run/chat-images';
import { prepareChatPictures } from './ai-run/chat-pictures';
import { resolveRunProvider } from './ai-run/connection';
import { contextEvent } from './ai-run/context-record';
import { type ResolvedModelRow } from './ai-run/contract';
import { endRun } from './ai-run/done-notification';
import {
  type EvalHold,
  evalLimits,
  evalProviderRouting,
  resolveEvalHold,
} from './ai-run/eval-hold';
import { executeRun } from './ai-run/execution';
import { type RunRoutingInput } from './ai-run/execution-types';
import {
  MAX_IMAGES_PER_RUN,
  type PagePicturesForPrompt,
  preparePagePictures,
  withPagePictures,
} from './ai-run/page-pictures';
import {
  buildRunMessages,
  loadConversationMessages,
  resolveImageDescriber,
  resolveModelRow,
  withConfiguredEndpoints,
} from './ai-run/preparation';
import { prepareRunTools, type RunPolicy } from './ai-run/run-tools';
import { RunTimeline } from './ai-run/timeline';
import {
  autonomyMessage,
  resolveRunAutonomyFor,
  resolveRunWriteMode,
  writeModeColumn,
  writeModeMessage,
} from './ai-run/write-mode';

export { type ResolvedModelRow } from './ai-run/contract';
export { toolCallTarget } from './ai-run/wire';

export interface AiRunDependencies {
  prisma: PrismaClient;
  /**
   * The provider this run should use, and whose key is paying (ADR-023).
   *
   * Resolved per run rather than injected once, because a workspace may have
   * brought its own provider key. A workspace without one gets the
   * deployment's provider, which is the object that used to be passed here.
   *
   * `providerId` is the run's `provider` column (issue #187): a checked
   * subscription preset such as `cline` answers through its own endpoint,
   * anything else through OpenRouter. `openRouter` is the OpenRouter provider
   * the same key pays for, which a configured compaction model needs because
   * its slug is an OpenRouter slug; absent means `provider` is that one.
   */
  providerFor: (
    workspaceId: string,
    providerId: string | undefined,
    purpose: InferencePurpose,
    identity?: RunIdentity,
  ) => Promise<Omit<ResolvedRunProvider, 'openRouter'> & { openRouter?: AiProvider }>;
  bus: RedisEventBus;
  storage: ObjectStorage;
  settings: (workspaceId?: string) => Promise<Settings>;
  /** `null` when `SERVICE_TOKEN_SECRET` is unset: the AI simply runs without tools. */
  toolRunnerFactory: ToolRunnerFactory | null;
  /** The container broker's socket, for the Python a run executes (issue #209); absent: none. */
  sandboxSocket?: string;
  /** Counts each tool call that ran (issue #402, ADR-125); absent in tests. */
  toolUsage?: ToolUsageTally;
  /** The approved tools of a workspace's external MCP servers (issue #196); absent in tests. */
  externalTools?: ExternalToolLoader;
  /**
   * The one route a run of a work item lays a refused call before the
   * requester through (issue #441), on a token for it alone; absent or null
   * leaves such a run without that way out.
   */
  callApprovalClientFor?: ((userId: string, runId: string) => ExocortexApiClient) | null;
  /**
   * Resolves (and caches) a vision companion preprocessor for a given model
   * slug. Deliberately widened to accept `null`, meaning "no explicit
   * companion was configured anywhere -- fall back to the deployment's
   * `OPENROUTER_VISION_MODEL` default" (see the vision companion resolution
   * below); the plan's literal signature took a mandatory `string`, but that
   * left no way to express the "use the env default" branch of the
   * conversation → model-row → env fallback chain it also specifies.
   */
  visionPreprocessorFor: (modelSlug: string | null, apiKey?: string) => VisionPreprocessor | null;
  /**
   * Who answers the tool routing's question (issue #206), with the key that
   * pays for the run's OpenRouter calls; `null` when there is nobody to ask.
   * Optional so a test that does not care about routing need not build one:
   * absent, Jev is never asked and a run with the setting on falls back.
   */
  decisionsFor?: (apiKey: string) => DecisionProvider | null;
  /** Counts the calls that are not the run's own turns (issue #462); absent in tests. */
  charge?: AiSideCharge;
  modelRegistry: (slug: string) => Promise<ResolvedModelRow | null>;
  /** Only used to ask for an endpoint refresh when a `latest` alias turns out to have moved (ADR-032). */
  queues: QueueRegistry;
  /**
   * Both search halves, for the pinned saved queries a system prompt may carry
   * (issue #75). `runSavedQuery` takes the two separately because the stored
   * question decides which of them answers it.
   */
  search: { hybrid: SearchAdapter; keyword: SearchAdapter };
  /**
   * This deployment's address (`APP_URL`): a page address pasted into a
   * message is recognised against it (issue #276). Absent in tests, which
   * then recognise in-app paths alone.
   */
  appUrl?: string;
}

/** A summary is no turn of the run, so its cost is counted beside it (issue #462). */
function countedSummary(provider: AiProvider, onCharge: OnCharge | undefined): AiProvider {
  return onCharge === undefined ? provider : chargedProvider(provider, onCharge);
}

/**
 * Whether this run may call tools at all.
 *
 * Decided before the message list because the system prompt has to tell the
 * model whether it can fetch the open page itself or has to say it cannot.
 */
function resolveToolAvailability(input: {
  settings: Settings;
  modelRow: ResolvedModelRow;
  run: AiRun;
  hasToolRunnerFactory: boolean;
}): { enabled: boolean; missingServiceToken: boolean } {
  const wanted =
    input.settings['ai.toolsEnabled'] &&
    input.modelRow.supportsTools &&
    input.run.conversationId !== null;
  return {
    enabled: wanted && input.hasToolRunnerFactory,
    missingServiceToken: wanted && !input.hasToolRunnerFactory,
  };
}

/**
 * What the turn loop needs to keep every request inside the providers that can
 * serve it (ADR-032).
 *
 * Built here rather than in the loop because it closes over everything the run
 * already resolved: the prompt's fixed part, the settings, and the way this
 * conversation gets smaller.
 */
function buildRunRouting(input: {
  dependencies: AiRunDependencies;
  modelRow: ResolvedModelRow;
  run: AiRun;
  settings: Settings;
  payload: JobContext<typeof QUEUE_NAMES.ai>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.ai>['logger'];
  base: AiMessage[];
  /** The open page's pictures (ADR-102): their note, and the pixels that ride on the latest message. */
  pagePictures: PagePicturesForPrompt | null;
  /** Chat pictures as pixels (ADR-097), read again from its cache after a compaction. */
  pixels: ChatImagePixels | null;
  provider: AiProvider;
  timeline: RunTimeline;
  toolsEnabled: boolean;
  requiresReasoningEffort: boolean;
  floorInputTokens: number;
  /** The agent profile's routing keys (issue #143), laid over the configured ones. */
  preferences: ProviderRoutingOverride | null;
}): RunRoutingInput {
  const { dependencies, modelRow, run, settings, payload, logger, base, pagePictures } = input;
  const { prisma, bus } = dependencies;

  return {
    endpoints: modelRow.endpoints,
    aliasTargetSlug: modelRow.aliasTargetSlug,
    usableSharePercent: settings['ai.compactionThresholdPercent'],
    requiresTools: input.toolsEnabled,
    requiresReasoningEffort: input.requiresReasoningEffort,
    floorInputTokens: input.floorInputTokens,
    preferences: input.preferences,
    // A run without a conversation carries its own message list and has
    // nothing to summarise, so it cannot make itself smaller.
    compact:
      run.conversationId === null
        ? null
        : async (budgetInputTokens: number): Promise<RunPromptMessage[]> => {
            await input.timeline.timed(
              () =>
                compactIfNeeded({
                  prisma,
                  provider: input.provider,
                  bus,
                  runId: run.id,
                  conversationId: run.conversationId!,
                  workspaceId: run.workspaceId,
                  budgetInputTokens,
                  systemPromptTokens: estimateTokens(base[0]?.content ?? ''),
                  keepRecentMessages: settings['ai.compactionKeepRecentMessages'],
                  summaryModel: settings['ai.compactionModelSlug'] ?? run.model,
                  correlationId: payload.correlationId,
                  logger,
                }),
              (result) =>
                result.compacted
                  ? {
                      kind: 'compaction',
                      data: { summarizedMessages: result.summarizedMessages, trigger: 'route' },
                    }
                  : null,
            );
            const reloaded = await loadConversationMessages(
              prisma,
              run.conversationId!,
              run.createdById,
              input.pixels,
            );
            const conversation = withPagePictures(reloaded, pagePictures);
            return pagePictures === null
              ? [...base, ...conversation]
              : [...base, pagePictures.note, ...conversation];
          },
    onAliasDrift: (actualModel: string): void => {
      // Marked and asked for, not repaired here: the snapshot is rebuilt in one
      // transaction by the refresh, and this run's plan stays valid either way.
      void (async () => {
        await prisma.aiModel.update({
          where: { id: modelRow.id },
          data: { endpointsStaleSince: new Date() },
        });
        await dependencies.queues.enqueue(QUEUE_NAMES.maintenance, {
          correlationId: payload.correlationId,
          task: 'sync-ai-model-routes',
          workspaceId: null,
          documentId: null,
        });
      })().catch((error: unknown) => {
        logger.warn('Could not ask for an endpoint refresh after alias drift', {
          model: run.model,
          actualModel,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    },
  };
}

/**
 * The run's write mode, role and limits, each the strictest of the settings,
 * the work item and the agent profile. A profile can only ever take
 * something away, so every number here is a minimum.
 */
export async function resolveRunPolicy(input: {
  prisma: PrismaClient;
  run: AiRun;
  settings: Settings;
  profile: RunProfile | null;
  evalHold: EvalHold | null;
}): Promise<RunPolicy> {
  const { prisma, run, settings, profile, evalHold } = input;
  const grantedMode = await resolveRunWriteMode({
    prisma,
    run,
    settings,
    profileWriteMode: profile?.snapshot.writeMode ?? null,
    evalWriteMode: evalHold?.writeMode ?? null,
  });
  // A grant only narrows (issue #208): a scoped run proposes everywhere but
  // on the pages a person granted, whatever the mode was before.
  const autonomy = await resolveRunAutonomyFor({
    prisma,
    run,
    writeMode: grantedMode,
    settings,
    evalRun: evalHold !== null,
  });
  const writeMode = autonomy.writeMode;
  const roleNote = await profileMessage({ prisma, profile, workspaceId: run.workspaceId });
  const modeNote = writeModeMessage(writeMode, run.workItemId !== null);
  const scopeNote = await autonomyMessage(prisma, autonomy);
  const base = deriveAiRunTimeouts(settings);
  const limits = evalLimits(
    evalHold,
    profileLimits(profile, {
      budgetMicroUsd: settings['ai.budgetMicroUsdPerRun'],
      maxToolIterations: settings['ai.maxToolIterations'],
      runBudgetMs: base.runBudgetMs,
    }),
  );
  return {
    profile,
    evalHold,
    writeMode,
    autonomousPageIds: autonomy.pageIds,
    autonomousSubtreeIds: autonomy.subtreeIds,
    notes: [
      ...(roleNote === null ? [] : [{ key: 'agent_role' as const, message: roleNote }]),
      ...(modeNote === null ? [] : [{ key: 'write_mode' as const, message: modeNote }]),
      ...(scopeNote === null ? [] : [{ key: 'write_mode' as const, message: scopeNote }]),
    ],
    timeouts: {
      ...base,
      runBudgetMs: limits.runBudgetMs,
      toolCallTimeoutMs: Math.min(base.toolCallTimeoutMs, limits.runBudgetMs),
    },
    budgetMicroUsd: limits.budgetMicroUsd,
    maxToolIterations: limits.maxToolIterations,
  };
}

/**
 * What a run gets to know about pictures (ADR-012, ADR-088, ADR-102): the
 * open page's pictures, described once and kept, and for a model that sees
 * sent as pixels too; and who describes a picture a tool returns later. Both
 * read the same describer choice, so a subscription preset's slug never
 * reaches OpenRouter (issue #207).
 */
async function prepareRunVision(input: {
  dependencies: AiRunDependencies;
  run: AiRun;
  settings: Settings;
  modelRow: ResolvedModelRow;
  conversationCompanionSlug: string | null;
  /** Chat pictures' pixel reader; `null` when this run sends no pixels (ADR-097). */
  pixels: ChatImagePixels | null;
  /** The conversation as it will be sent, with the chat's own pixels on it. */
  conversation: readonly RunPromptMessage[];
  apiKey: string;
  correlationId: string;
  logger: JobContext<typeof QUEUE_NAMES.ai>['logger'];
}): Promise<{
  pagePictures: PagePicturesForPrompt | null;
  describeImage: ToolImageDescriber | null;
}> {
  const { dependencies, run, settings, logger } = input;
  const describer = resolveImageDescriber({
    settings,
    modelRow: input.modelRow,
    conversationCompanionSlug: input.conversationCompanionSlug,
    visionPreprocessorFor: (modelSlug: string | null) =>
      dependencies.visionPreprocessorFor(modelSlug, input.apiKey),
    correlationId: input.correlationId,
  });
  const describeImage = describer?.describe ?? null;
  if (run.documentId === null) return { pagePictures: null, describeImage };
  // A page shared from another workspace keeps its pictures there, and is
  // looked at only while the grant still holds (issue #234).
  const reach = await resolveOpenPageReach({
    prisma: dependencies.prisma,
    runWorkspaceId: run.workspaceId,
    documentId: run.documentId,
    userId: run.createdById,
  });
  if (reach === null) return { pagePictures: null, describeImage };
  const pagePictures = await preparePagePictures({
    prisma: dependencies.prisma,
    storage: dependencies.storage,
    describer,
    decisions: dependencies.decisionsFor?.(input.apiKey) ?? null,
    pixels: input.pixels,
    conversation: input.conversation,
    workspaceId: reach.workspaceId,
    documentId: run.documentId,
    readerId: run.createdById,
    ownWorkspace: reach.workspaceId === run.workspaceId,
    maxImages: settings['ai.visionMaxImagesPerRun'] ?? MAX_IMAGES_PER_RUN,
    correlationId: input.correlationId,
    logger,
  }).catch((error: unknown) => {
    logger.info("Skipping the open page's pictures for this run", {
      runId: run.id,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  });
  return { pagePictures, describeImage };
}

/**
 * The eval attempt (issue #146) and the agent profile (issue #143) a run
 * works under, and the provider keys both lay over the configuration. Null
 * when the run was refused, because an attempt that cannot hold its run must
 * not let it run unheld.
 */
async function resolveRunHold(input: {
  prisma: PrismaClient;
  bus: RedisEventBus;
  run: AiRun;
  payload: JobContext<typeof QUEUE_NAMES.ai>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.ai>['logger'];
}): Promise<{
  hold: EvalHold | null;
  profile: RunProfile | null;
  providerPreferences: ProviderRoutingOverride | null;
} | null> {
  const { prisma, run } = input;
  const evalHold = await resolveEvalHold({ prisma, run });
  if (evalHold.kind === 'refused') {
    await refuseRun({
      ...input,
      errorCode: 'eval_attempt_invalid',
      reason: `The eval attempt cannot hold this run: ${evalHold.reason}`,
    });
    return null;
  }
  const hold = evalHold.kind === 'held' ? evalHold.hold : null;
  const profile = await resolveRunProfile({
    prisma,
    run,
    ...(hold === null ? {} : { evalProfileId: hold.agentProfileId }),
  });
  return {
    hold,
    profile,
    providerPreferences: evalProviderRouting(profile?.providerRouting ?? null, hold),
  };
}

/** The row as it starts running, with what it is held to and where its logs are. */
async function markRunning(input: {
  prisma: PrismaClient;
  run: AiRun;
  /** Who pays for the run's own turns (issue #406, stage 4); null leaves the row as it is. */
  billing: RunBilling | null;
  writeMode: AiWriteMode;
  autonomousPageIds: readonly string[];
  autonomousSubtreeIds: readonly string[];
  profile: RunProfile | null;
  correlationId: string;
}): Promise<void> {
  await input.prisma.aiRun.update({
    where: { id: input.run.id },
    data: {
      status: 'RUNNING',
      startedAt: new Date(),
      heartbeatAt: new Date(),
      // Written when the run starts, not when it finishes: a run that fails
      // halfway still spent whoever's money it was spending.
      ...(input.billing === null ? {} : billingColumns(input.billing)),
      writeMode: writeModeColumn(input.writeMode),
      // The grant this run starts with (issue #208): the API reads it on
      // every write, beside the work item's current one.
      autonomousPageIds: [...input.autonomousPageIds],
      autonomousSubtreeIds: [...input.autonomousSubtreeIds],
      // Where the logs of this run are (issue #145): every line it writes
      // carries this id.
      correlationId: input.correlationId,
      // What the profile said at this moment (issue #143), so a later edit
      // of the profile does not rewrite what this run was held to.
      ...profileColumns(input.profile),
    },
  });
}

/**
 * Keeps the run's trace id on its row (issue #145), so the inspector can
 * name the trace. Called from inside the run's span, the only place the id
 * exists; nothing is written when tracing is off.
 */
async function recordTraceId(prisma: PrismaClient, runId: string): Promise<void> {
  const traceId = currentTraceIds()?.traceId ?? null;
  if (traceId !== null) await prisma.aiRun.update({ where: { id: runId }, data: { traceId } });
}

/**
 * Executes an AI run outside the API process.
 *
 * The provider is behind the `AiProvider` contract, so switching from the mock
 * provider to a real one changes configuration only. CLI agents (Claude Code,
 * Codex) will be executed from here too, inside their own isolated sandbox, and
 * never inside the API or the Next.js server (docs/ai-architecture.md).
 *
 * This function is the sequence, not the work: admission, preparation, the
 * provider loop and the terminal write each live in `ai-run/`.
 */
export function createAiRunProcessor(dependencies: AiRunDependencies) {
  const { prisma, bus } = dependencies;
  let loggedMissingServiceTokenWarning = false;

  return async ({
    payload,
    logger,
    reportProgress,
  }: JobContext<typeof QUEUE_NAMES.ai>): Promise<void> => {
    const admitted = await admitRun({
      prisma,
      bus,
      payload,
      logger,
      settings: dependencies.settings,
    });
    if (admitted === null) return;
    const { run, settings } = admitted;
    // What the run does, step by step, for the run inspector (issue #145).
    const timeline = new RunTimeline(prisma, run.id, logger, dependencies.toolUsage);

    // Whose key pays for this run, and therefore which provider makes the
    // call; resolved first, so the vision companion is paid by the same key.
    // A key that cannot be read or used gets no run at all (#260, #406).
    const resolution = await resolveRunProvider({ dependencies, run, payload, logger, timeline });
    if (resolution === null) return;
    // `payer`: the person's own connections, who pays and who pays a fallback (#406).
    const { provider, key, openRouter, ...payer } = resolution;
    // A summary is written by the conversation's own model unless a
    // compaction model is configured, and that one is an OpenRouter slug: a
    // subscription endpoint would bill it outside the plan, or refuse it.
    // Nobody to pay OpenRouter: the run's own model summarises (#406).
    const ownSummary = openRouter ?? withFixedModel(provider, run.model);
    const byOwnModel = settings['ai.compactionModelSlug'] === null;
    const summaryScope = (byOwnModel ? payer.billing : key.connection)?.scope ?? 'SYSTEM';
    const summaryProvider = countedSummary(
      byOwnModel ? provider : ownSummary,
      dependencies.charge?.('compaction', summaryScope !== 'SYSTEM'),
    );

    // The agent profile this run works under, if it is an attempt at work
    // that has one (issue #143): its role, its limits, its tools, and routing
    // keys that narrow the endpoints before anything is planned.
    const held = await resolveRunHold({ prisma, bus, run, payload, logger });
    if (held === null) return;
    const { hold, profile, providerPreferences } = held;

    const modelRow = withConfiguredEndpoints(
      await resolveModelRow({
        modelRegistry: dependencies.modelRegistry,
        provider,
        run,
        logger,
      }),
      settings,
      providerPreferences,
    );
    const conversation =
      run.conversationId === null
        ? null
        : await prisma.aiConversation.findUnique({ where: { id: run.conversationId } });

    const tools = resolveToolAvailability({
      settings,
      modelRow,
      run,
      hasToolRunnerFactory: dependencies.toolRunnerFactory !== null,
    });
    if (tools.missingServiceToken && !loggedMissingServiceTokenWarning) {
      logger.warn('Tool calling is unavailable: SERVICE_TOKEN_SECRET is not configured');
      loggedMissingServiceTokenWarning = true;
    }

    // The admin setting is the ceiling for one answer; a model that caps its own
    // output lower wins, because asking a provider for more than the model can
    // return is a request error. Without this the adapter fell back to its own
    // default and `ai.maxOutputTokens` changed nothing about a run.
    //
    // Resolved before the prompt is built: how much answer is reserved decides
    // how much prompt fits, and which providers could serve it at all (ADR-032).
    const maxOutputTokens = Math.min(
      settings['ai.maxOutputTokens'],
      modelRow.maxOutputTokens ?? Number.POSITIVE_INFINITY,
    );
    const requiresReasoningEffort = run.reasoningLevel !== 'NONE';

    const conversationCompanionSlug = conversation?.visionCompanionSlug ?? null;
    // Pictures on the conversation's messages are described and screened
    // before the prompt is built; a model that sees gets them as pixels too
    // (issue #223, ADR-097).
    // The open page's pictures below are described by the same choice (#207).
    const vision = {
      dependencies,
      run,
      settings,
      modelRow,
      conversationCompanionSlug,
      apiKey: key.apiKey,
      correlationId: payload.correlationId,
      logger,
    };
    const { pixels, foreign: chatFilesForeign } = await prepareChatPictures(vision);

    const { base, rest, floorInputTokens, promptSections } = await buildRunMessages({
      prisma,
      // Only a compaction asks the provider anything while the prompt is built.
      provider: summaryProvider,
      bus,
      run,
      settings,
      timeline,
      pixels,
      context: {
        toolsEnabled: tools.enabled,
        contextWindowTokens: modelRow.contextWindowTokens,
        endpoints: modelRow.endpoints,
        reservedOutputTokens: maxOutputTokens,
        requiresReasoningEffort,
        search: dependencies.search,
        appUrl: dependencies.appUrl ?? null,
        payload,
        logger,
      },
    });

    const { pagePictures, describeImage } = await prepareRunVision({
      ...vision,
      pixels,
      conversation: rest,
    });
    // The mode, the role and the limits this run is held to (issues #141 and
    // #143): told to the model up front, enforced by the loop and, through
    // its signed token, by the API.
    const policy = await resolveRunPolicy({ prisma, run, settings, profile, evalHold: hold });
    const { timeouts, writeMode } = policy;
    // Who chooses the tools, the loop that offers them, and what the prompt
    // says about the rest (issues #121 and #206).
    const { runner, notes } = await prepareRunTools({
      enabled: tools.enabled,
      dependencies,
      run,
      settings,
      rest,
      policy,
      apiKey: key.apiKey,
      correlationId: payload.correlationId,
      timeline,
      describeImage,
      logger,
    });
    const foreign = { pageFiles: pagePictures?.foreign === true, chatFilesForeign, promptSections };
    const carried = await noteForeignBeforeFirstTurn(prisma, run, runner, foreign);

    const preamble: AiMessage[] = [...base, ...notes.map((note) => note.message)];
    const messages: RunPromptMessage[] = [
      ...preamble,
      ...(pagePictures === null ? [] : [pagePictures.note]),
      ...withPagePictures(rest, pagePictures),
    ];

    timeline.record(
      contextEvent({
        promptSections,
        notes,
        pagePictures,
        documentId: run.documentId,
        conversation: rest,
        tools: runner?.toolContext() ?? null,
        carriedForeignOrigins: carried,
      }),
    );

    await markRunning({
      prisma,
      run,
      billing: payer.billing,
      writeMode,
      autonomousPageIds: policy.autonomousPageIds,
      autonomousSubtreeIds: policy.autonomousSubtreeIds,
      profile,
      correlationId: payload.correlationId,
    });
    await reportProgress(5, 'generating');

    // The span that holds the whole answer together (issue #57): the turns,
    // the tool calls and the provider requests underneath it are what turn
    // "the run took eight seconds" into "the third tool call took six".
    // Ids, durations and usage only -- never a prompt, a message or a result.
    const outcome = await withSpan(
      'ai.run',
      async (span) => {
        await recordTraceId(prisma, run.id);
        const result = await executeRun({
          prisma,
          provider,
          bus,
          run,
          payload,
          logger,
          timeouts,
          runner,
          timeline,
          toolsEnabled: tools.enabled,
          maxOutputTokens,
          maxToolIterations: tools.enabled ? policy.maxToolIterations : 0,
          budgetMicroUsd: policy.budgetMicroUsd,
          messages,
          workspaceKey: key.usedOwnKey,
          ...payer,
          routing: buildRunRouting({
            dependencies,
            modelRow,
            run,
            settings,
            payload,
            logger,
            // With the notes, so a compaction between turns keeps the run's
            // mode, role and tool offer rather than only the system prompt.
            base: preamble,
            pagePictures,
            pixels,
            // The routing input's provider writes compaction summaries, nothing else.
            provider: summaryProvider,
            timeline,
            toolsEnabled: tools.enabled,
            requiresReasoningEffort,
            floorInputTokens,
            preferences: providerPreferences,
          }),
        });
        span.setAttributes({
          'ai.run.tool_iterations': result.toolIterations,
          'ai.usage.input_tokens': result.usage?.inputTokens,
          'ai.usage.output_tokens': result.usage?.outputTokens,
          'ai.usage.cost_micro_usd': result.usage?.providerCostMicroUsd ?? undefined,
        });
        // A run that fails writes its own terminal status rather than throwing
        // (see `QUEUE_JOB_OPTIONS`), so without this the span of a failed run
        // would look exactly like the span of a successful one.
        if (result.failure !== null) span.setStatus('error', result.failure.code);
        return result;
      },
      {
        correlationId: payload.correlationId,
        attributes: {
          'ai.run.id': run.id,
          'ai.model': run.model,
          'ai.provider': provider.id,
          'ai.tools_enabled': tools.enabled,
          'exocortex.workspace_id': run.workspaceId,
        },
      },
    );

    // Every step is written before the terminal status, so a client that
    // reloads on the status change never sees a timeline that is still growing.
    await timeline.flush();
    await endRun({ dependencies, run, payload, logger, reportProgress, outcome, modelRow });
  };
}
