import {
  chargedEmbeddings,
  createEmbeddingClient,
  createKeyedEmbeddingProvider,
  createProviderRoutingResolver,
  type DocumentTextExtractor,
  type ImageGenerator,
  localEmbeddingProvider,
  type PdfDocumentInfoReader,
  type VisionPreprocessor,
} from '@exocortex/ai';
import { embeddingWorkspaceFor, parseCredentialKey } from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import {
  type BackgroundInferencePurpose,
  type InferencePurpose,
  isLocalEmbeddingModel,
  semanticSearchOptions,
  type Settings,
} from '@exocortex/contracts';
import {
  type AiSideCharge,
  AiSideUsageTally,
  chargeTo,
  createOpsRecorder,
  createPrismaClient,
  HybridSearchAdapter,
  type OpsRecorder,
  PostgresSearchAdapter,
  type PrismaClient,
  type SearchAdapter,
  ToolUsageTally,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { createMailerFromEnv, type Mailer } from '@exocortex/mail';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { QueueRegistry, RedisEventBus } from '@exocortex/queue';
import { type ObjectStorage, S3ObjectStorage } from '@exocortex/storage';

import {
  type AiKeyResolver,
  hasDeploymentKey,
  type ResolvedAiKey,
  type ResolvedRunProvider,
  type RunIdentity,
} from './ai-key';
import {
  buildApiClientFactory,
  buildRunApiClientFactory,
  buildToolRunnerFactory,
} from './api-access';
import {
  type CalendarAccountCredentialsRef,
  type CalendarCredentials,
  createCalendarCredentialResolver,
} from './calendar/credentials';
import { createWorkspaceDecisions } from './decision-workers';
import { createProgressPublisher, type JobProgressEvent } from './job-progress';
import { createMediaFactories } from './media-factories';
import { readModelRow } from './model-registry';
import { type PdfEngine } from './pdf-engine';
import { type ResolvedModelRow } from './processors/ai-run';
import { createPushSender, type PushSender } from './push/send';
import { vapidKeysFromEnv } from './push/vapid';
import {
  type BackgroundProviderFactory,
  type CompanionKeyResolver,
  createRunProviders,
  providerWithKey,
} from './run-provider';
import { createSettingsReader } from './settings-reader';
import { type ToolRunnerFactory } from './tool-runner';
import { type WorkspaceDecisions } from './workspace-decisions';

export { type JobProgressEvent } from './job-progress';

/**
 * Everything the worker's processors are handed, built once at boot.
 *
 * Separate from `main.ts` because wiring is not starting: this file answers
 * "what does this deployment have available" (a Docling container or not, a
 * service token or not, a reminder command or not), and `main.ts` answers
 * "which queues does it listen on". Every optional piece resolves to `null`
 * rather than throwing, so a missing line in `.env` never stops the boot.
 */
export interface WorkerRuntime {
  prisma: PrismaClient;
  queues: QueueRegistry;
  bus: RedisEventBus;
  /**
   * A provider for work nobody asks for in person, named by its purpose
   * (issue #406, stage 3): memory capture and consolidation, overview pages,
   * an automation's model call. Every request asks the model registry who
   * serves the model (issue #187) and the connection resolver who pays, as
   * `system` on the deployment's connection unless the caller names a
   * principal and a policy (an automation in its owner's own workspace). An
   * AI run asks `providerFor` instead.
   */
  backgroundProvider: BackgroundProviderFactory;
  /**
   * A Decisions API client for background work of one purpose (screening a
   * file, the search and memory shadows), asked per workspace whose content it
   * is about.
   */
  backgroundDecisions: (purpose: BackgroundInferencePurpose) => WorkspaceDecisions;
  /**
   * Whose OpenRouter key pays for a picture drawn for a person (issue #406,
   * stage 3), or `null` when the picture belongs to a personal run and none
   * of the person's own connections can draw it.
   */
  companionKeyFor: CompanionKeyResolver;
  /**
   * The provider one run should use, plus who is paying for it (issue #52).
   *
   * Built per run rather than once at boot: `createAiProvider` allocates an
   * object around a fetch client, which is cheap enough to do per run and the
   * only way a workspace's own key can reach the call at all.
   */
  providerFor: (
    workspaceId: string,
    providerId: string | undefined,
    purpose: InferencePurpose,
    identity?: RunIdentity,
  ) => Promise<ResolvedRunProvider>;
  storage: ObjectStorage;
  search: HybridSearchAdapter;
  /**
   * Full text alone, for the callers that need to hand both halves to
   * `runSavedQuery` -- a pinned saved query in a system prompt (issue #75).
   * The same object the hybrid adapter falls back to, built once here so the
   * two cannot be configured differently.
   */
  keywordSearch: SearchAdapter;
  /**
   * The configuration in force, optionally inside one workspace (ADR-023).
   *
   * A processor that has a `workspaceId` must pass it: without it the answer
   * is the deployment's, and a workspace that set its own system prompt would
   * silently be run with somebody else's. Jobs that genuinely span the
   * installation (snapshot pruning, index maintenance) call it with nothing.
   */
  readSettings: (workspaceId?: string) => Promise<Settings>;
  toolRunnerFactory: ToolRunnerFactory | null;
  apiClientFor:
    ((userId: string, headers?: Readonly<Record<string, string>>) => ExocortexApiClient) | null;
  /** The same, with the run's id signed into the token (issue #237). */
  runApiClientFor: ((userId: string, runId: string) => ExocortexApiClient) | null;
  resolveCalendarCredentials: (
    account: CalendarAccountCredentialsRef,
  ) => CalendarCredentials | null;
  /** Counts the operational events the admins are told about (issue #385, ADR-111). */
  ops: OpsRecorder;
  /**
   * Counts the built-in AI's tool calls (issue #402, ADR-125). Started here,
   * written every few seconds, and stopped by `main.ts` before the database
   * connection closes, so the last calls of a deploy are not lost.
   */
  toolUsage: ToolUsageTally;
  /**
   * Counts the model calls no run accounts for (issue #462, ADR-153), on the
   * same terms: written every few seconds, stopped by `main.ts`.
   */
  sideUsage: AiSideUsageTally;
  charge: AiSideCharge;
  /**
   * How an encrypted notification reaches a device (issue #30, ADR-048).
   *
   * Null on a deployment with no VAPID key pair, which is the ordinary state
   * of a fresh installation: push is then simply off, and every other part of
   * the worker is unchanged.
   */
  pushSender: PushSender | null;
  /**
   * The worker's SMTP transport (issue #102).
   *
   * Not nullable, unlike `pushSender` beside it: a deployment without a relay
   * gets a mailer that logs what it would have sent, so the mail queue keeps
   * working and says so instead of every job failing on a missing dependency.
   */
  mailer: Mailer;
  /**
   * An image generator for one model slug, optionally paid for with a
   * workspace's own key (issue #252), on the same terms as the vision
   * companion below.
   */
  imageGeneratorFor: (modelSlug: string | null, apiKey?: string) => ImageGenerator | null;
  /**
   * Whose OpenRouter key pays for a call made for this workspace (ADR-023,
   * ADR-090): its own when it has a readable one, the deployment's otherwise.
   */
  aiKeyFor: AiKeyResolver;
  /**
   * A vision companion for one model slug, optionally paid for with a
   * workspace's own key. Without a key it is the deployment's, cached per
   * slug; with one it is built fresh, because a cache keyed by a secret is not
   * a cache worth having.
   */
  visionPreprocessorFor: (modelSlug: string | null, apiKey?: string) => VisionPreprocessor | null;
  pdfDocumentInfo: PdfDocumentInfoReader;
  pdfExtractorChain: (settings: Settings, workspaceId: string) => Promise<readonly PdfEngine[]>;
  /**
   * The local office converter (issue #38). One instance rather than a
   * factory: it reads no settings and holds no credential, so there is
   * nothing for a per-job rebuild to pick up.
   */
  officeExtractor: DocumentTextExtractor;
  modelRegistry: (slug: string) => Promise<ResolvedModelRow | null>;
  publishProgress: (event: JobProgressEvent) => Promise<void>;
  /**
   * The deployment's `CREDENTIAL_ENCRYPTION_KEY`, parsed once at boot, or null
   * when it has none or it is unusable.
   *
   * The automation processor and the calendar's credential resolver take it
   * from here; the AI key resolver parses its own, because it was written
   * before there was a second reader.
   * A malformed key must never stop the worker from booting (R2), so a parse
   * failure is logged and becomes `null`.
   */
  credentialKey: Buffer | null;
}

/**
 * Composition only: every piece is built by the module that owns it, and this
 * function decides nothing beyond which of them exist on this deployment
 * (issue #97 moved the factories out).
 */
export function createWorkerRuntime(env: WorkerEnv, logger: Logger): WorkerRuntime {
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
  const readSettings = createSettingsReader(prisma, logger);
  // One recorder for every provider this process builds (issue #385): what it
  // counts becomes the admins' notices, so a refusal is not only a log line.
  const ops = createOpsRecorder(prisma, (what, error) => {
    logger.warn('Could not record an operational event', {
      what,
      reason: error instanceof Error ? error.message : String(error),
    });
  });
  // One resolver for every provider this process builds, whoever pays: which
  // providers may serve a model is the deployment's decision (ADR-063), and a
  // workspace's own key changes the bill, not the routing.
  const providerRoutingFor = createProviderRoutingResolver({
    readGlobal: async () => (await readSettings())['ai.providerRouting'],
    readOverride: async (slug) =>
      (await prisma.aiModel.findUnique({ where: { slug }, select: { providerRouting: true } }))
        ?.providerRouting ?? null,
  });
  const deploymentOpenRouter = providerWithKey(
    env,
    logger,
    env.OPENROUTER_API_KEY ?? '',
    providerRoutingFor,
    ops,
  );
  // A subscription's opt-in fallback to OpenRouter (ADR-083), read per call.
  // Synthetic has no deployment key and never will (issue #405, ADR-129): the
  // resolver finds no deployment connection for it, so background work
  // pointed at one of its models refuses instead of reaching for anybody's
  // own subscription.
  const fallbackEnabled = async (): Promise<boolean> =>
    (await readSettings())['ai.subscriptionFallback'];

  const sideUsage = new AiSideUsageTally(prisma, {
    onError: (error, droppedCalls) => {
      logger.warn('Model calls beside the runs could not be counted', {
        droppedCalls,
        reason: error instanceof Error ? error.message : String(error),
      });
    },
  });
  sideUsage.start();
  const charge = chargeTo(sideUsage);

  const { aiKeyFor, providerFor, companionKeyFor, backgroundProvider } = createRunProviders({
    charge,
    prisma,
    env,
    logger,
    ops,
    providerRoutingFor,
    deploymentOpenRouter,
    fallbackEnabled,
  });

  // The key for one background purpose and the workspace whose content the
  // call carries, resolved per call as `system` (issue #406, stage 3; issue
  // #418): the deployment's, or the workspace's own where the deployment's may
  // not be used. The embeddings, the decisions and the hosted PDF reader.
  const backgroundKeyFor =
    (purpose: BackgroundInferencePurpose) =>
    (workspaceId: string): Promise<ResolvedAiKey> =>
      aiKeyFor(workspaceId, { purpose, principal: { kind: 'system' } });

  const { keywordSearch, search } = createSearch(env, logger, prisma, readSettings, {
    keyFor: backgroundKeyFor('embedding'),
    charge,
  });

  /*
   * Push notifications (issue #30, ADR-048). The key pair is a credential and
   * lives in the environment, never in the `setting` table (ADR-023). Half a
   * pair is no pair, which `vapidKeysFromEnv` decides, and an absent one
   * leaves push off without stopping the boot.
   */
  const toolUsage = new ToolUsageTally(prisma, {
    onError: (error, droppedCalls) => {
      logger.warn('Tool calls could not be counted', {
        droppedCalls,
        reason: error instanceof Error ? error.message : String(error),
      });
    },
  });
  toolUsage.start();
  const vapidKeys = vapidKeysFromEnv(env);
  const credentialKey = readCredentialKey(env, logger);

  return {
    prisma,
    queues: new QueueRegistry({ redisUrl: env.REDIS_URL, logger }),
    bus,
    backgroundProvider,
    backgroundDecisions: (purpose) =>
      createWorkspaceDecisions(env, logger, {
        keyFor: async (workspaceId) => (await backgroundKeyFor(purpose)(workspaceId)).apiKey,
        charge,
      }),
    companionKeyFor,
    providerFor,
    aiKeyFor,
    storage: createStorage(env, logger),
    search,
    keywordSearch,
    readSettings,
    toolRunnerFactory: buildToolRunnerFactory(env, logger),
    apiClientFor: buildApiClientFactory(env),
    runApiClientFor: buildRunApiClientFactory(env),
    resolveCalendarCredentials: createCalendarCredentialResolver({
      environment: process.env,
      defaultBaseUrl: env.CALDAV_URL ?? env.MAILBOX_CALDAV_URL,
      encryptionKey: credentialKey,
      logger,
    }),
    ops,
    toolUsage,
    sideUsage,
    charge,
    pushSender: vapidKeys === null ? null : createPushSender({ keys: vapidKeys }),
    // One transport for the process, closed on shutdown by `main.ts`.
    mailer: createMailerFromEnv({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      from: env.SMTP_FROM,
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      logger,
    }),
    ...createMediaFactories(env, logger, charge, backgroundKeyFor('extraction')),
    modelRegistry: (slug) => readModelRow(prisma, slug),
    publishProgress: createProgressPublisher(bus),
    credentialKey,
  };
}

export function createStorage(env: WorkerEnv, logger: Logger): ObjectStorage {
  return new S3ObjectStorage({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    logger,
  });
}

/**
 * The search projection, both halves of it (issue #34, AP4).
 *
 * Takes `readSettings` because the semantic half is a runtime setting, not a
 * boot-time one: turning it on in the administration area has to reach the
 * next indexing job without a restart.
 */
function createSearch(
  env: WorkerEnv,
  logger: Logger,
  prisma: PrismaClient,
  readSettings: (workspaceId?: string) => Promise<Settings>,
  embedding: {
    keyFor: (workspaceId: string) => Promise<ResolvedAiKey>;
    charge: AiSideCharge;
  },
): { keywordSearch: SearchAdapter; search: HybridSearchAdapter } {
  const keywordSearch = new PostgresSearchAdapter(prisma);
  const local = localEmbeddingProvider(env.EMBEDDING_LOCAL_BASE_URL);
  const search = new HybridSearchAdapter({
    prisma,
    keyword: keywordSearch,
    // The index and every query in one model space, never paid by a person
    // (issue #406, stage 3; ADR-020).
    embeddings: createEmbeddingClient({
      local: chargedEmbeddings(local, embedding.charge('embedding', false)),
      openrouter: createKeyedEmbeddingProvider({
        providerId: env.AI_PROVIDER,
        logger,
        appUrl: env.APP_URL,
        baseUrl: env.OPENROUTER_BASE_URL,
        // A stored key can pay where the deployment has none (issue #418).
        configured: hasDeploymentKey(env) || (env.CREDENTIAL_ENCRYPTION_KEY ?? '').length > 0,
        keyFor: async (workspaceId) => {
          const key = await embedding.keyFor(workspaceId);
          return { apiKey: key.apiKey, ownKey: key.usedOwnKey };
        },
        onCharge: (ownKey) => embedding.charge('embedding', ownKey),
      }),
    }),
    options: async () => semanticSearchOptions(await readSettings()),
    logger,
    // The embedding provider sees a workspace's pages only when the
    // workspace allows it (issue #406, stage 4) and somebody may pay (issue
    // #418); otherwise full text alone. A local model is no provider: nothing
    // leaves this deployment.
    embeddingWorkspace: async (workspaceIds, model) =>
      isLocalEmbeddingModel(model)
        ? (workspaceIds[0] ?? null)
        : embeddingWorkspaceFor(prisma, workspaceIds, hasDeploymentKey(env)),
  });
  return { keywordSearch, search };
}

/** See `WorkerRuntime.credentialKey`: a malformed key is logged, never fatal. */
function readCredentialKey(env: WorkerEnv, logger: Logger): Buffer | null {
  try {
    return parseCredentialKey(env.CREDENTIAL_ENCRYPTION_KEY);
  } catch (error: unknown) {
    logger.error('Ignoring CREDENTIAL_ENCRYPTION_KEY: it is not usable', error);
    return null;
  }
}
