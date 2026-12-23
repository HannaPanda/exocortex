import { createGuardedFetch } from '@exocortex/ai';
import { type WorkerEnv } from '@exocortex/config';
import {
  AI_QUEUE_LOCK_DURATION_MS,
  AI_QUEUE_STALLED_INTERVAL_MS,
  type AttachmentTextErrorCode,
  PROJECT_BUILD_QUEUE_LOCK_DURATION_MS,
  PROJECT_BUILD_QUEUE_STALLED_INTERVAL_MS,
  QUEUE_NAMES,
  RENDER_QUEUE_LOCK_DURATION_MS,
  RENDER_QUEUE_STALLED_INTERVAL_MS,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { startAccountWorkers } from './account-workers';
import { buildCallApprovalClientFactory } from './api-access';
import { startApprovedCallWorker } from './approved-call-worker';
import { remindVia } from './calendar/remind-via';
import { startChannelWorkers } from './channel-workers';
import {
  decisionProviderFactory,
  decisionRecorder,
  startDecisionShadowWorker,
} from './decision-workers';
import { createExternalToolLoader } from './external-mcp-tools';
import { startMaintenanceWorkers } from './maintenance-workers';
import { createAiRunProcessor } from './processors/ai-run';
import { createAttachmentTextProcessor } from './processors/attachment-text';
import { createAutomationProcessor } from './processors/automation';
import { createCalendarSyncProcessor } from './processors/calendar-sync';
import { createConversationCompactionProcessor } from './processors/conversation-compaction';
import { createConversationTitleProcessor } from './processors/conversation-title';
import { createDatabaseAiFillProcessor } from './processors/database-ai-fill';
import { createDocumentCoverProcessor } from './processors/document-cover';
import { createDocumentOverviewProcessor } from './processors/document-overview';
import { createEntityRescanProcessor } from './processors/entity-rescan';
import { createImageGenerationProcessor } from './processors/image-generation';
import { createImageRunRecorder } from './processors/image-run';
import { createIndexDocumentProcessor } from './processors/index-document';
import { createMailDeliveryProcessor } from './processors/mail-delivery';
import { createMaterializeDocumentProcessor } from './processors/materialize-document';
import { createMemoryCaptureProcessor } from './processors/memory-capture';
import { createMemoryConsolidateProcessor } from './processors/memory-consolidate';
import { createNotionImportProcessor } from './processors/notion-import';
import { createPageIconSuggestionProcessor } from './processors/page-icon-suggestion';
import { createProjectBuildProcessor } from './processors/project-build';
import { createPushDeliveryProcessor } from './processors/push-delivery';
import { createRenderProcessor } from './processors/render';
import { createSearchAnswerProcessor } from './processors/search-answer';
import { createWorkflowProcessor } from './processors/workflow';
import { type WorkerRuntime } from './runtime';
import { startTranscriptionWorker } from './transcription/workers';

/**
 * What the shutdown path needs from a started worker, and nothing else.
 *
 * Structural rather than `ReturnType<typeof createTypedWorker>`: each queue has
 * its own payload type, so all of them only share this much.
 */
export interface QueueWorker {
  worker: { close: () => Promise<void> };
  connection: { quit: () => Promise<unknown> };
}

/**
 * Every queue this process listens on: four groups, then the single ones.
 *
 * Concurrency is per queue and deliberately uneven: materialization is cheap
 * and parallel, PDF extraction is an external call and runs one at a time so it
 * cannot crowd document materialization out.
 */
export function startQueueWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  return [
    ...startCoreWorkers(env, runtime, logger),
    ...startMediaWorkers(env, runtime, logger),
    ...startMemoryWorkers(env, runtime, logger),
    ...startDeliveryWorkers(env, runtime, logger),
    startPageIconSuggestionWorker(env, runtime, logger),
    startSearchAnswerWorker(env, runtime, logger),
    startDecisionShadowWorker(env, runtime, logger),
    startImageGenerationWorker(env, runtime, logger),
    startApprovedCallWorker(env, runtime, logger),
    startTranscriptionWorker(env, runtime, logger),
    ...startImportExportWorkers(env, runtime, logger),
    ...startChannelWorkers(env, runtime, logger),
  ];
}

/** Materialization, search indexing, the AI runs, requested compactions and the maintenance sweeps. */
function startCoreWorkers(env: WorkerEnv, runtime: WorkerRuntime, logger: Logger): QueueWorker[] {
  const {
    prisma,
    queues,
    bus,
    providerFor,
    storage,
    search,
    keywordSearch,
    readSettings,
    toolRunnerFactory,
    visionPreprocessorFor,
    modelRegistry,
    publishProgress,
    toolUsage,
  } = runtime;

  const materialization = createTypedWorker({
    name: QUEUE_NAMES.documentMaterialization,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 4,
    handler: createMaterializeDocumentProcessor({
      prisma,
      queues,
      bus,
      settings: readSettings,
    }),
    onProgress: async (payload, progress, step, job) => {
      await publishProgress({
        queue: QUEUE_NAMES.documentMaterialization,
        workspaceId: payload.workspaceId,
        correlationId: payload.correlationId,
        jobId: job.id ?? '',
        progress,
        step,
        documentId: payload.documentId,
      });
    },
    onCompleted: async (payload, job, durationMs) => {
      await bus.publish({
        type: 'job.completed',
        workspaceId: payload.workspaceId,
        correlationId: payload.correlationId,
        emittedAt: new Date().toISOString(),
        payload: {
          jobId: job.id ?? '',
          queue: QUEUE_NAMES.documentMaterialization,
          progress: 100,
          step: 'done',
          documentId: payload.documentId,
          durationMs,
        },
      });
    },
    onFailed: async (payload, job, error) => {
      if (payload === null) return;
      await bus.publish({
        type: 'job.failed',
        workspaceId: payload.workspaceId,
        correlationId: payload.correlationId,
        emittedAt: new Date().toISOString(),
        payload: {
          jobId: job?.id ?? '',
          queue: QUEUE_NAMES.documentMaterialization,
          progress: 0,
          step: 'failed',
          documentId: payload.documentId,
          reason: error.message,
          attemptsMade: job?.attemptsMade ?? 0,
          willRetry: (job?.attemptsMade ?? 0) < (job?.opts.attempts ?? 1),
        },
      });
    },
  });

  const indexing = createTypedWorker({
    name: QUEUE_NAMES.searchIndexing,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 4,
    handler: createIndexDocumentProcessor({ prisma, search, settings: readSettings }),
  });

  const ai = createTypedWorker({
    name: QUEUE_NAMES.ai,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    // A run's own budget (`ai.maxRunMs`) can run into the minutes, so the
    // queue's lock has to comfortably outlast it; `stalledInterval` follows
    // the same reasoning (see `packages/contracts/src/ai-runtime.ts`).
    lockDuration: AI_QUEUE_LOCK_DURATION_MS,
    stalledInterval: AI_QUEUE_STALLED_INTERVAL_MS,
    handler: createAiRunProcessor({
      prisma,
      providerFor,
      bus,
      storage,
      settings: readSettings,
      toolRunnerFactory,
      externalTools: createExternalToolLoader({ prisma, env, logger, settings: readSettings }),
      callApprovalClientFor: buildCallApprovalClientFactory(env),
      sandboxSocket: env.EXOCORTEX_SANDBOX_SOCKET,
      visionPreprocessorFor,
      decisionsFor: decisionProviderFactory(env, logger, runtime.charge),
      modelRegistry,
      queues,
      search: { hybrid: search, keyword: keywordSearch },
      appUrl: env.APP_URL,
      toolUsage,
      charge: runtime.charge,
    }),
    onFailed: async (payload, job, error) => {
      if (payload === null) return;
      logger.error('AI job failed', error, { runId: payload.runId, jobId: job?.id });

      // `createAiRunProcessor` never throws on a provider or timeout failure --
      // it writes a terminal status itself -- so landing here at all means an
      // infrastructure error (crashed process, lost database connection) left
      // the row on PENDING or RUNNING. Second rescue path alongside the
      // maintenance reaper (`reap-stale-ai-runs`), and a faster one: this
      // fires the moment BullMQ gives up rather than on the reaper's
      // up-to-a-minute cycle. Guarded on attempts exhausted, since the `ai`
      // queue's `attempts: 1` still leaves this the only attempt anyway.
      const attemptsAllowed = job?.opts.attempts ?? 1;
      if (job !== undefined && job.attemptsMade < attemptsAllowed) return;
      const closed = await prisma.aiRun.updateMany({
        where: { id: payload.runId, status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'FAILED', errorCode: 'ai_run_abandoned', finishedAt: new Date() },
      });
      if (closed.count === 1) {
        await bus.publish({
          type: 'ai.run.failed',
          workspaceId: payload.workspaceId,
          correlationId: payload.correlationId,
          emittedAt: new Date().toISOString(),
          payload: {
            runId: payload.runId,
            status: 'failed',
            errorCode: 'ai_run_abandoned',
            reason: 'The job failed and BullMQ has no attempts left',
            detail: null,
            detailKey: null,
            detailArgs: null,
            // A fixed English line and no text of the run's, so the room may hear it
            // (issue #357).
            recipientUserId: null,
          },
        });
      }
    },
  });

  // A compaction somebody asked for (issue #287): one summariser call per
  // request, paid like the run the next message would be. Concurrency 1,
  // because nobody waits on two at once and a burst only meets rate limits.
  // One attempt: the processor settles the request itself, and a retry would
  // buy the same summary twice.
  const conversationCompaction = createTypedWorker({
    name: QUEUE_NAMES.conversationCompaction,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createConversationCompactionProcessor({
      prisma,
      bus,
      settings: readSettings,
      providerFor,
      charge: runtime.charge,
    }),
  });

  // A title somebody asked for in the rename dialog (issue #233): one short
  // model call, answered to the request that waits for it. Concurrency 2, so
  // one slow answer does not hold up the next person's dialog. One attempt:
  // the request does not wait for a retry.
  const conversationTitle = createTypedWorker({
    name: QUEUE_NAMES.conversationTitle,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createConversationTitleProcessor({
      prisma,
      settings: readSettings,
      providerFor,
      charge: runtime.charge,
    }),
  });

  // A database column filled by its AI instruction (issue #237, ADR-099):
  // one batch at a time per worker, because each batch already asks a few
  // cells at once and a second would only meet the provider's rate limits.
  // One attempt: a batch settles its own cells, and a retry is a new batch
  // somebody asks for.
  const databaseAiFill = createTypedWorker({
    name: QUEUE_NAMES.databaseAiFill,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createDatabaseAiFillProcessor({
      prisma,
      bus,
      settings: readSettings,
      providerFor,
      runApiClientFor: runtime.runApiClientFor,
      apiClientFor: runtime.apiClientFor,
    }),
  });

  return [
    materialization,
    indexing,
    ai,
    ...startMaintenanceWorkers(env, runtime, logger),
    conversationCompaction,
    conversationTitle,
    databaseAiFill,
  ];
}

/**
 * Page symbols somebody asked for in the picker (issue #351): one short
 * model call answered to the waiting request, like a title, and recorded as
 * an `ai_run` of kind SUGGESTION. Concurrency 2 and one attempt, for the same
 * reasons as the title. Its own function because `startCoreWorkers` is at
 * the length limit.
 */
function startPageIconSuggestionWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker {
  const { prisma, providerFor, readSettings } = runtime;
  return createTypedWorker({
    name: QUEUE_NAMES.pageIconSuggestion,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createPageIconSuggestionProcessor({
      settings: readSettings,
      providerFor,
      recordRun: createImageRunRecorder({ prisma, logger }),
    }),
  });
}

/**
 * A search's short answer (issue #298): one model call without tools,
 * answered to the waiting request and recorded as an `ai_run` of kind
 * SUGGESTION, like page symbols. Concurrency 2 and one attempt, for the same
 * reasons as the title.
 */
function startSearchAnswerWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker {
  const { prisma, providerFor, readSettings } = runtime;
  return createTypedWorker({
    name: QUEUE_NAMES.searchAnswer,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createSearchAnswerProcessor({
      settings: readSettings,
      providerFor,
      recordRun: createImageRunRecorder({ prisma, logger }),
    }),
  });
}

/**
 * A picture somebody waits for (issue #350, ADR-106): one image model call
 * answered to the waiting request and recorded as an `ai_run` of kind IMAGE.
 * Concurrency 2, like a title: a request is open behind every job, and one
 * slow picture should not make the next person's run out of time. Its own
 * function because `startMediaWorkers` is at the length limit.
 */
function startImageGenerationWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker {
  const { prisma, imageGeneratorFor, companionKeyFor, apiClientFor, readSettings } = runtime;
  return createTypedWorker({
    name: QUEUE_NAMES.imageGeneration,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createImageGenerationProcessor({
      imageGeneratorFor,
      companionKeyFor,
      recordImageRun: createImageRunRecorder({ prisma, logger }),
      apiClientFor,
      settings: readSettings,
    }),
  });
}

/**
 * The two memory queues (issue #34, #46), each counting a job that gave up
 * for the admins' evening summary (issue #385).
 */
function startMemoryWorkers(env: WorkerEnv, runtime: WorkerRuntime, logger: Logger): QueueWorker[] {
  // Concurrency 1: one model call per finished session, and several sessions
  // ending at once is exactly the burst that should queue rather than fan out
  // into parallel paid calls.
  const memoryCapture = createTypedWorker({
    name: QUEUE_NAMES.memoryCapture,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createMemoryCaptureProcessor({
      // Memory is background work (issue #406, stage 3): the deployment's
      // connection pays, resolved per call, and never a person's.
      provider: runtime.backgroundProvider('memory'),
      providerFor: (workspaceId) => runtime.backgroundProvider('memory', { workspaceId }),
      ops: runtime.ops,
      apiClientFor: runtime.apiClientFor,
      settings: runtime.readSettings,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL ?? null,
      // The gate's shadow (issue #108) on the deployment's key, like the distiller.
      decisions: runtime.backgroundDecisions('memory'),
      recordDecision: decisionRecorder(runtime, logger),
    }),
  });

  // Concurrency 1 for the same reason: a nightly fan-out over ten projects is
  // ten paid calls, and they should be ten in a row rather than ten at once.
  const memoryConsolidate = createTypedWorker({
    name: QUEUE_NAMES.memoryConsolidate,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createMemoryConsolidateProcessor({
      prisma: runtime.prisma,
      provider: runtime.backgroundProvider('memory'),
      providerFor: (workspaceId) => runtime.backgroundProvider('memory', { workspaceId }),
      ops: runtime.ops,
      apiClientFor: runtime.apiClientFor,
      settings: runtime.readSettings,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL ?? null,
    }),
  });

  return [memoryCapture, memoryConsolidate];
}

/**
 * Notion imports (issue #390, ADR-115), one at a time: each reads its archive
 * by ranges and writes through the API at a pace that leaves the rate limit
 * to everybody else. The account's export and deletion (issue #150) are
 * `account-workers.ts`.
 */
function startImportExportWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  const { prisma, storage, apiClientFor } = runtime;
  return [
    createTypedWorker({
      name: QUEUE_NAMES.notionImport,
      redisUrl: env.REDIS_URL,
      logger,
      concurrency: 1,
      handler: createNotionImportProcessor({
        prisma,
        storage,
        apiClientFor,
        apiBaseUrl: env.API_URL,
      }),
    }),
    ...startAccountWorkers(env, runtime, logger),
  ];
}

/** Everything that turns a file, a page or a calendar into something else. */
function startMediaWorkers(env: WorkerEnv, runtime: WorkerRuntime, logger: Logger): QueueWorker[] {
  const {
    prisma,
    queues,
    bus,
    backgroundProvider,
    storage,
    readSettings,
    apiClientFor,
    resolveCalendarCredentials,
    pushSender,
    imageGeneratorFor,
    companionKeyFor,
    pdfDocumentInfo,
    pdfExtractorChain,
    officeExtractor,
    credentialKey,
  } = runtime;

  // Concurrency 1: a PDF extraction is an external call and must not crowd out
  // document materialization. The office converter beside it is a local call
  // measured in milliseconds, so it has nothing to gain from a lane of its own.
  const attachmentText = createTypedWorker({
    name: QUEUE_NAMES.attachmentText,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createAttachmentTextProcessor({
      prisma,
      storage,
      queues,
      extractors: pdfExtractorChain,
      officeExtractor,
      documentInfo: pdfDocumentInfo,
      settings: readSettings,
      // The deployment's connection, like the extraction engines in front of
      // it, resolved per call as `system` (issue #406, stage 3).
      decisions: runtime.backgroundDecisions('decision'),
      // The same connection and purpose as reading a file (issue #463).
      describePicture: async (correlationId) => {
        const { apiKey } = await runtime.aiKeyFor(null, {
          purpose: 'extraction',
          principal: { kind: 'system' },
        });
        const vision = runtime.visionPreprocessorFor(null, apiKey);
        if (vision === null) return null;
        return {
          model: vision.model,
          describe: (image, label, language) =>
            vision.describeImage({
              data: Buffer.from(image.data, 'base64'),
              mimeType: image.mimeType,
              label,
              language,
              correlationId,
              timeoutMs: 30_000,
            }),
        };
      },
    }),
    onFailed: async (payload, job, error) => {
      if (payload === null) return;
      logger.error('Attachment text extraction job failed', error, {
        attachmentId: payload.attachmentId,
        jobId: job?.id,
      });

      // Once BullMQ is out of retries the row would otherwise stay PENDING for
      // good, and `GET /attachments/:id/text` only re-enqueues a FAILED or
      // NOT_APPLICABLE one -- so the attachment would report "extraction is
      // still running" forever with nothing left to run it.
      const attempts = job?.opts.attempts ?? 0;
      if (job !== undefined && job.attemptsMade >= attempts) {
        await prisma.attachment.updateMany({
          where: { id: payload.attachmentId, textStatus: 'PENDING' },
          data: {
            textStatus: 'FAILED',
            textErrorCode: 'failed' satisfies AttachmentTextErrorCode,
            textExtractionError: `Extraction failed after ${job.attemptsMade} attempts: ${
              error instanceof Error ? error.message : String(error)
            }`.slice(0, 500),
          },
        });
      }
    },
  });

  // Concurrency 1: an image model is slow, expensive and rate limited, and a
  // page has exactly one cover -- there is nothing to gain from drawing two at
  // once, and a burst would only hit the provider's limit.
  const documentCover = createTypedWorker({
    name: QUEUE_NAMES.documentCover,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createDocumentCoverProcessor({
      imageGeneratorFor,
      companionKeyFor,
      recordImageRun: createImageRunRecorder({ prisma, logger }),
      apiClientFor,
      bus,
      settings: readSettings,
    }),
  });

  // Concurrency 1 for the same reason as every other paid call here: a page
  // tree that changes in a burst should produce a queue of compositions, not a
  // fan-out of parallel requests at a provider's rate limit.
  const documentOverview = createTypedWorker({
    name: QUEUE_NAMES.documentOverview,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createDocumentOverviewProcessor({
      prisma,
      // Nobody asked for it in person (issue #406, stage 3): the deployment's
      // connection, never the last editor's.
      provider: backgroundProvider('overview'),
      // Per workspace, so its list of allowed providers is asked (stage 4).
      providerFor: (workspaceId) => backgroundProvider('overview', { workspaceId }),
      queues,
      bus,
      settings: readSettings,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL ?? null,
    }),
  });

  // Concurrency 1: this talks to someone else's mail server. Two passes over the
  // same account would race on the sync token, and a parallel burst per calendar
  // is how a sync gets itself rate limited.
  const calendarSync = createTypedWorker({
    name: QUEUE_NAMES.calendarSync,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createCalendarSyncProcessor({
      prisma,
      apiClientFor,
      credentialsFor: resolveCalendarCredentials,
      // A whole calendar's multiget can be large; past this it is not a calendar.
      guardedFetch: createGuardedFetch({ maxResponseBytes: CALENDAR_RESPONSE_LIMIT }),
      // Null when neither push (a VAPID pair) nor Telegram (a bot token) is
      // configured, so the sweep keeps its old shape on a deployment that
      // sends no notifications at all (issue #211, ADR-135).
      pushReminder:
        pushSender === null && env.TELEGRAM_BOT_TOKEN === undefined
          ? null
          : remindVia({
              prisma,
              queues,
              push: pushSender !== null,
              telegram: env.TELEGRAM_BOT_TOKEN !== undefined,
            }),
      settings: readSettings,
      appUrl: env.APP_URL,
    }),
  });

  // Concurrency 1 because a rescan is a full-text scan of the deployment, and
  // two of them at once is the one way this cheap job becomes expensive.
  const entityRescan = createTypedWorker({
    name: QUEUE_NAMES.entityRescan,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    handler: createEntityRescanProcessor({ prisma, settings: readSettings }),
  });

  // Concurrency 2: an automation is either a short POST to somebody else's
  // server or one paid model call, and a page tree somebody reorganised can
  // fire a handful at once. Two keeps that moving without turning a burst of
  // rules into a burst of spending.
  const automation = createTypedWorker({
    name: QUEUE_NAMES.automation,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createAutomationProcessor({
      prisma,
      // Who pays is decided per rule (issue #406, stage 3): see `automation.ts`.
      providerFor: (scope) => backgroundProvider('automation', scope),
      apiClientFor,
      settings: readSettings,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL ?? null,
      credentialKey,
      queues,
      appUrl: env.APP_URL,
    }),
  });

  // Concurrency 4: a workflow step is a few short transactions (issue #161).
  // A node that does real work starts it elsewhere -- a work item, an AI run
  // -- and waits without holding a worker, so this number bounds database
  // load, not spending; the run's own limits bound that.
  const workflow = createTypedWorker({
    name: QUEUE_NAMES.workflow,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 4,
    handler: createWorkflowProcessor({
      prisma,
      queues,
      settings: readSettings,
      apiClientFor,
      bus,
    }),
  });

  // Both LaTeX queues start their container through the broker (issue #183).
  const latex = {
    prisma,
    storage,
    apiClientFor,
    settings: readSettings,
    bus,
    sandboxSocket: env.EXOCORTEX_SANDBOX_SOCKET,
  };

  // Concurrency 1: a LaTeX run is CPU-bound and this host shares its cores with
  // everything else on it. Two builds at once would not finish a single PDF any
  // sooner and would take the machine down with them on a big document.
  const render = createTypedWorker({
    name: QUEUE_NAMES.render,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    // `render.timeoutSeconds` allows a build up to fifteen minutes, so the lock
    // has to outlast it or BullMQ declares the job stalled and hands it to a
    // second worker while the first one is still holding a container open.
    lockDuration: RENDER_QUEUE_LOCK_DURATION_MS,
    stalledInterval: RENDER_QUEUE_STALLED_INTERVAL_MS,
    handler: createRenderProcessor(latex),
  });

  // Concurrency 1 for the same reason as the render queue: latexmk is
  // CPU-bound and this host shares its cores with everything else on it.
  const projectBuild = createTypedWorker({
    name: QUEUE_NAMES.projectBuild,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 1,
    lockDuration: PROJECT_BUILD_QUEUE_LOCK_DURATION_MS,
    stalledInterval: PROJECT_BUILD_QUEUE_STALLED_INTERVAL_MS,
    handler: createProjectBuildProcessor(latex),
  });

  return [
    attachmentText,
    documentCover,
    documentOverview,
    calendarSync,
    entityRescan,
    automation,
    workflow,
    render,
    projectBuild,
  ];
}

/**
 * The two queues that hand something to somebody outside this deployment.
 *
 * Their own function because they are the only workers here whose concurrency
 * is somebody else's business: a push service and an SMTP relay both have an
 * opinion about how fast a client may go, and neither number has anything to
 * do with what this host can carry.
 */
function startDeliveryWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  const { prisma, pushSender, mailer } = runtime;

  // Concurrency 4: a notification is one small HTTPS POST per device and the
  // job spends its life waiting for a push service to answer. Four is enough
  // that a slow service cannot hold up an appointment reminder for somebody
  // else, and small enough that a fan-out never looks like an attack.
  const push = createTypedWorker({
    name: QUEUE_NAMES.push,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 4,
    handler: createPushDeliveryProcessor({ prisma, sender: pushSender }),
  });

  // Concurrency 2: an SMTP hop is short and spends its time waiting, but a
  // relay is a shared resource with its own opinion about how fast a client
  // may go (issue #102). Two keeps a digest fan-out moving without ever
  // looking like a burst worth rate limiting.
  const mail = createTypedWorker({
    name: QUEUE_NAMES.mail,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createMailDeliveryProcessor({ mailer }),
  });

  return [push, mail];
}

/** Upper bound for one CalDAV answer from a person's own server (issue #379). */
const CALENDAR_RESPONSE_LIMIT = 32 * 1024 * 1024;
