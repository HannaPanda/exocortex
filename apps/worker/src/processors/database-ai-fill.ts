import {
  AI_NO_ELIGIBLE_PROVIDER,
  AiCancelledError,
  AiProviderError,
  isAccountRestriction,
} from '@exocortex/ai';
import {
  AI_RUN_HEARTBEAT_INTERVAL_MS,
  type AiConnectionScope,
  type AiFillCellErrorCode,
  type AiFillCellResultRequest,
  aiFillCellResultResponseSchema,
  type AiFillMaterial,
  aiFillMaterialSchema,
  aiFillStartResponseSchema,
  type AiRunDiagnosis,
  type AiRunStatus,
  type AiUsage,
  type DatabaseAiFillJob,
  INFERENCE_POLICIES,
  parseAiFillAnswerText,
  type QUEUE_NAMES,
  type Settings,
  sharedInferencePolicy,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type JobHandler, type RedisEventBus } from '@exocortex/queue';

import {
  AiConnectionRefusedError,
  billingColumns,
  billingOf,
  WorkspaceKeyUnreadableError,
} from '../ai-key';
import { type CompanionProviderFor } from '../companion';
import { germanDiagnosis } from '../diagnosis';

import { estimateCostMicroUsd } from './ai-run/completion';
import { keyRefusalReason, ownKeyPays } from './ai-run/provider-refusal';
import { buildAiFillPrompt } from './database-ai-fill-prompt';
import { columnValuesFor } from './maintenance-tasks/ai-auto-fill';

/** Cells asked at the same time. Small: a batch is not meant to race a chat for the provider. */
const CELL_CONCURRENCY = 3;
/** Failed model calls in a row after which the batch stops rather than paying for more. */
const MAX_CONSECUTIVE_MODEL_FAILURES = 3;
/** An answer is one value; anything longer is the model ignoring the format. */
const MAX_OUTPUT_TOKENS = 2_048;
/** Leaves the reaper's deadline (`ai.maxRunMs` + 30 s) to a batch that ends on time. */
const DEADLINE_MARGIN_MS = 10_000;

export interface DatabaseAiFillDependencies {
  prisma: PrismaClient;
  bus: RedisEventBus;
  settings: (workspaceId?: string) => Promise<Settings>;
  /**
   * The same resolution an AI run uses, as the person the batch runs for, so
   * the connection their chat would use pays (ADR-090, ADR-091, ADR-129).
   */
  providerFor: CompanionProviderFor;
  /** A client for the person who started the batch, its token carrying the batch's id. */
  runApiClientFor: ((userId: string, runId: string) => ExocortexApiClient) | null;
  /** A client for a column's instruction author, to start its automatic fill. */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
}

/** Why a batch stopped before its last cell, as the cells left over record it. */
type StopReason = Extract<
  AiFillCellErrorCode,
  'key_refused' | 'model_refused' | 'model_failed' | 'budget_exceeded' | 'timed_out' | 'run_ended'
>;

/**
 * Stops that say something about every cell left: the provider refused the
 * key or the model, so asking the next cell would be refused the same way.
 * Those cells are recorded as failed with that reason, so the table shows why
 * instead of an untouched cell (issue #331); any other stop cancels them.
 */
const STOPS_FAILING_THE_REST: ReadonlySet<StopReason> = new Set(['key_refused', 'model_refused']);

/**
 * Works through one AI fill of a database column (issue #237, ADR-099).
 *
 * The API decided which cells the batch holds; this asks the model once per
 * cell and hands every answer back to the API, which checks it against the
 * column and the cell as they are by then and writes it as the person who
 * started the batch. Nothing here touches a value: the worker reaches the
 * domain through REST (ADR-014).
 *
 * The batch is an `ai_run` of kind FILL, so it is paid with the workspace's
 * key, watched by the reaper through its heartbeat and counted in the usage
 * report like any run. Cancelling it in the API is seen within one heartbeat.
 */
export function createDatabaseAiFillProcessor(
  dependencies: DatabaseAiFillDependencies,
): JobHandler<typeof QUEUE_NAMES.databaseAiFill> {
  return async ({ payload, logger }) => {
    if (payload.kind === 'auto') {
      return { outcome: await startAutomaticFills(dependencies, payload, logger) };
    }
    const run = await loadBatch(dependencies.prisma, payload.runId);
    if (run === null) {
      logger.info('AI fill skipped: the batch is gone or no longer waiting', {
        runId: payload.runId,
      });
      return { outcome: 'skipped' };
    }
    const batch = new FillBatch(dependencies, run, logger, payload.correlationId);
    return { outcome: await batch.run() };
  };
}

type AutoJob = Extract<DatabaseAiFillJob, { kind: 'auto' }>;

/**
 * A row of a database with a self-filling column was created or changed
 * (queued by the outbox dispatcher, debounced per row): asks the API to start
 * one batch per column that answers this trigger, each as the account that
 * wrote that column's instruction. The API decides the rest exactly as for a
 * batch somebody started, in `replace_ai`; a refusal (the author may no
 * longer change the row, the AI was switched off, the column changed since)
 * is an answer, not a failure, so the job never retries into a loop.
 */
async function startAutomaticFills(
  dependencies: DatabaseAiFillDependencies,
  payload: AutoJob,
  logger: Logger,
): Promise<'started' | 'skipped'> {
  const clientFor = dependencies.apiClientFor;
  if (clientFor === null) {
    logger.warn('Automatic AI fill skipped: SERVICE_TOKEN_SECRET is not configured');
    return 'skipped';
  }
  const columns = await dependencies.prisma.databaseProperty.findMany({
    where: {
      documentId: payload.databaseId,
      ai: { autoFill: { in: columnValuesFor(payload.trigger) }, updatedById: { not: null } },
    },
    select: { id: true, ai: { select: { updatedById: true } } },
  });
  let started = 0;
  for (const column of columns) {
    const authorId = column.ai?.updatedById;
    if (authorId === null || authorId === undefined) continue;
    try {
      const answer = await clientFor(authorId).request({
        method: 'POST',
        path: `/api/documents/${payload.databaseId}/ai-fills/auto`,
        body: { propertyId: column.id, rowId: payload.rowId, trigger: payload.trigger },
        responseSchema: aiFillStartResponseSchema,
      });
      if (answer.run !== null) started += 1;
    } catch (error) {
      if (!(error instanceof ExocortexApiError)) throw error;
      logger.info('Automatic AI fill not started', {
        propertyId: column.id,
        rowId: payload.rowId,
        code: error.code,
      });
    }
  }
  return started > 0 ? 'started' : 'skipped';
}

type BatchRow = NonNullable<Awaited<ReturnType<typeof loadBatch>>>;

async function loadBatch(prisma: PrismaClient, runId: string) {
  const run = await prisma.aiRun.findUnique({
    where: { id: runId },
    select: {
      id: true,
      status: true,
      kind: true,
      workspaceId: true,
      createdById: true,
      provider: true,
      model: true,
      aiFill: { select: { databaseId: true, origin: true } },
    },
  });
  if (run === null || run.kind !== 'FILL' || run.aiFill === null || run.status !== 'PENDING') {
    return null;
  }
  return { ...run, databaseId: run.aiFill.databaseId, origin: run.aiFill.origin };
}

/**
 * Whom an automatic fill may spend (issue #406, stage 3): a row somebody else
 * changed in a shared workspace never spends the instruction author's own
 * key, the same rule an automation follows. A fill somebody asked for, and an
 * automatic one in the author's personal workspace, are paid like their chat.
 */
async function fillPolicy(
  prisma: PrismaClient,
  batch: Pick<BatchRow, 'origin' | 'workspaceId' | 'createdById'>,
): Promise<readonly AiConnectionScope[] | undefined> {
  if (batch.origin !== 'AUTOMATIC') return undefined;
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: batch.workspaceId },
    select: { userId: true },
  });
  const personal = members.length === 1 && members[0]?.userId === batch.createdById;
  return personal ? undefined : sharedInferencePolicy(INFERENCE_POLICIES.fill);
}

type Resolved = Awaited<ReturnType<DatabaseAiFillDependencies['providerFor']>>;

/** One batch from PENDING to its end. */
class FillBatch {
  private readonly prisma: PrismaClient;
  private stop: StopReason | null = null;
  private cancelled = false;
  private consecutiveFailures = 0;
  private readonly abort = new AbortController();
  /** Why the provider refused, as facts for every reader (ADR-059); the first one wins. */
  private diagnosis: AiRunDiagnosis | null = null;
  /** Whether the workspace's own key pays, for the diagnosis to say whose settings to change. */
  private ownKey = false;

  constructor(
    private readonly dependencies: DatabaseAiFillDependencies,
    private readonly batch: BatchRow,
    private readonly logger: Logger,
    private readonly correlationId: string,
  ) {
    this.prisma = dependencies.prisma;
  }

  async run(): Promise<string> {
    const clientFor = this.dependencies.runApiClientFor;
    if (clientFor === null) {
      this.logger.error('AI fill cannot run: SERVICE_TOKEN_SECRET is not set', undefined, {
        runId: this.batch.id,
      });
      return this.failBeforeStart('ai_fill_unavailable', 'run_ended');
    }
    const settings = await this.dependencies.settings(this.batch.workspaceId);
    let resolved: Resolved;
    try {
      const policy = await fillPolicy(this.prisma, this.batch);
      resolved = await this.dependencies.providerFor(
        this.batch.workspaceId,
        this.batch.provider,
        'fill',
        {
          principal: { kind: 'user', userId: this.batch.createdById },
          model: this.batch.model,
          ...(policy === undefined ? {} : { policy }),
        },
      );
    } catch (error) {
      if (error instanceof AiConnectionRefusedError) {
        this.logger.warn('AI fill refused: no connection may pay for it', {
          runId: this.batch.id,
          code: error.code,
        });
        return this.failBeforeStart('ai_connection_refused', 'run_ended', {
          key: 'connectionRefused',
          args: {
            code: error.code,
            provider: error.provider,
            model: this.batch.model,
            scope: error.scope,
          },
        });
      }
      if (!(error instanceof WorkspaceKeyUnreadableError)) throw error;
      this.logger.warn('AI fill refused: the workspace key cannot be read', {
        runId: this.batch.id,
        reason: error.reason,
      });
      return this.failBeforeStart('ai_key_unreadable', 'key_unreadable', {
        key: 'keyUnreadable',
        args: { reason: error.reason },
      });
    }
    // A person's own connection pays whatever it serves; otherwise a
    // subscription the deployment holds stays the deployment's (#406).
    this.ownKey =
      resolved.primary?.scope === 'USER' ||
      ownKeyPays(this.batch.provider, resolved.key.usedOwnKey);

    const startedAt = new Date();
    const started = await this.prisma.aiRun.updateMany({
      where: { id: this.batch.id, status: 'PENDING' },
      data: {
        status: 'RUNNING',
        startedAt,
        heartbeatAt: startedAt,
        // The connection that pays the model's own provider (issue #406, stage 4).
        ...billingColumns(billingOf(resolved.primary ?? resolved.key.connection)),
      },
    });
    if (started.count === 0) return 'skipped';
    await this.announce('running');

    const prices = (await this.prisma.aiModel.findUnique({
      where: { slug: this.batch.model },
      select: { inputMicroUsdPerMTok: true, outputMicroUsdPerMTok: true },
    })) ?? { inputMicroUsdPerMTok: null, outputMicroUsdPerMTok: null };
    const tally = new UsageTally(prices);
    const heartbeat = setInterval(() => this.beat(), AI_RUN_HEARTBEAT_INTERVAL_MS);
    try {
      await this.work({ clientFor, resolved, settings, tally, startedAt });
    } finally {
      clearInterval(heartbeat);
    }
    return this.finish(tally, startedAt);
  }

  private halt(reason: StopReason): void {
    this.stop ??= reason;
    this.abort.abort();
  }

  /** Keeps the reaper away, and is how a cancel in the API reaches the worker. */
  private beat(): void {
    void this.prisma.aiRun
      .updateMany({
        where: { id: this.batch.id, status: 'RUNNING' },
        data: { heartbeatAt: new Date() },
      })
      .then((beat) => {
        if (beat.count > 0) return;
        this.cancelled = true;
        this.halt('run_ended');
      })
      .catch(() => undefined);
  }

  private async work(input: {
    clientFor: (userId: string, runId: string) => ExocortexApiClient;
    resolved: Resolved;
    settings: Settings;
    tally: UsageTally;
    startedAt: Date;
  }): Promise<void> {
    const cells = await this.prisma.databaseAiFillCell.findMany({
      where: { aiRunId: this.batch.id, status: 'QUEUED' },
      orderBy: { position: 'asc' },
      select: { id: true },
    });
    const deadline = input.startedAt.getTime() + input.settings['ai.maxRunMs'] - DEADLINE_MARGIN_MS;
    const budget = input.settings['ai.budgetMicroUsdPerRun'];
    let next = 0;
    const lane = async (): Promise<void> => {
      while (this.stop === null) {
        if (Date.now() > deadline) return this.halt('timed_out');
        const cell = cells[next];
        next += 1;
        if (cell === undefined) return;
        try {
          await this.fillOne(cell.id, input);
        } catch (error) {
          // A refusal from the API (the cell was cancelled, the batch ended)
          // concerns that cell; the batch goes on.
          if (!(error instanceof ExocortexApiError)) throw error;
          this.logger.warn('AI fill: the API refused a cell', {
            runId: this.batch.id,
            cellId: cell.id,
            code: error.code,
          });
        }
        if (budget !== null && input.tally.costMicroUsd() >= budget) this.halt('budget_exceeded');
      }
    };
    await Promise.all(Array.from({ length: CELL_CONCURRENCY }, () => lane()));
  }

  private async fillOne(
    cellId: string,
    input: {
      clientFor: (userId: string, runId: string) => ExocortexApiClient;
      resolved: Resolved;
      settings: Settings;
      tally: UsageTally;
    },
  ): Promise<void> {
    const client = input.clientFor(this.batch.createdById, this.batch.id);
    const base = `/api/ai-fills/${this.batch.id}/cells/${cellId}`;
    const post = async (body: AiFillCellResultRequest): Promise<void> => {
      await client.request({
        method: 'POST',
        path: `${base}/result`,
        body,
        responseSchema: aiFillCellResultResponseSchema,
      });
    };
    const material = await client.request({
      method: 'GET',
      path: `${base}/material`,
      responseSchema: aiFillMaterialSchema,
    });
    if (material.status !== 'ready') return;

    const answer = await this.ask(material, input);
    if (answer.ok) {
      const parsed = parseAiFillAnswerText(answer.text);
      await post(
        parsed.ok
          ? { outcome: 'answer', value: parsed.value }
          : { outcome: 'failed', errorCode: 'answer_unreadable' },
      );
      return;
    }
    if (answer.code === 'run_ended') {
      await post({ outcome: 'failed', errorCode: this.stop ?? 'run_ended' }).catch(() => undefined);
      return;
    }
    await post({ outcome: 'failed', errorCode: answer.code });
  }

  /** One model call for one cell, and what its failure means for the batch. */
  private async ask(
    material: Extract<AiFillMaterial, { status: 'ready' }>,
    input: { resolved: Resolved; settings: Settings; tally: UsageTally },
  ): Promise<
    | { ok: true; text: string }
    | { ok: false; code: 'run_ended' | 'key_refused' | 'model_refused' | 'model_failed' }
  > {
    try {
      const result = await input.resolved.provider.generate({
        messages: buildAiFillPrompt(material),
        model: this.batch.model,
        maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, input.settings['ai.maxOutputTokens']),
        temperature: 0.2,
        timeoutMs: input.settings['ai.timeoutMs'],
        signal: this.abort.signal,
        correlationId: this.correlationId,
        toolChoice: 'none',
      });
      input.tally.add(result.usage);
      this.consecutiveFailures = 0;
      return { ok: true, text: result.text };
    } catch (error) {
      if (error instanceof AiCancelledError || this.abort.signal.aborted) {
        return { ok: false, code: 'run_ended' };
      }
      const status = error instanceof AiProviderError ? (error.status ?? undefined) : undefined;
      const keyReason = keyRefusalReason(status);
      if (keyReason !== null) {
        this.diagnosis ??= {
          key: 'keyRefused',
          args: {
            reason: keyReason,
            provider: this.batch.provider,
            model: this.batch.model,
            ownKey: this.ownKey,
          },
        };
        this.halt('key_refused');
        return { ok: false, code: 'key_refused' };
      }
      // Nobody would serve the model: the account's guardrails or data policy
      // exclude it, which no other cell will change (issue #331). Read from
      // the provider's own message, like a chat run's (ADR-059).
      if (error instanceof AiProviderError && error.code === AI_NO_ELIGIBLE_PROVIDER) {
        this.diagnosis ??= {
          key: 'noEligibleProvider',
          args: {
            cause: isAccountRestriction(error.message) ? 'account' : 'unknown',
            model: this.batch.model,
            ownKey: this.ownKey,
          },
        };
        this.logger.warn('AI fill: no provider would serve the model', {
          runId: this.batch.id,
          reason: error.message,
        });
        this.halt('model_refused');
        return { ok: false, code: 'model_refused' };
      }
      this.consecutiveFailures += 1;
      this.logger.warn('AI fill: the model call for a cell failed', {
        runId: this.batch.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_MODEL_FAILURES) this.halt('model_failed');
      return { ok: false, code: 'model_failed' };
    }
  }

  private async finish(tally: UsageTally, startedAt: Date): Promise<string> {
    const finishedAt = new Date();
    const reason = this.stop;
    await this.prisma.databaseAiFillCell.updateMany({
      where: { aiRunId: this.batch.id, status: { in: ['QUEUED', 'RUNNING'] } },
      data: {
        status: reason !== null && STOPS_FAILING_THE_REST.has(reason) ? 'FAILED' : 'CANCELLED',
        errorCode: reason ?? 'run_ended',
        finishedAt,
      },
    });
    const { status, errorCode } = this.cancelled
      ? { status: 'CANCELLED' as const, errorCode: null }
      : RUN_END[reason ?? 'done'];

    // The money was spent whoever ended the batch: usage is written even on
    // a cancelled row, the status only where the batch is still the worker's.
    await this.prisma.aiRun.update({
      where: { id: this.batch.id },
      data: { ...tally.columns(), durationMs: finishedAt.getTime() - startedAt.getTime() },
    });
    const explained = status === 'FAILED' ? this.diagnosis : null;
    const closed = await this.prisma.aiRun.updateMany({
      where: { id: this.batch.id, status: 'RUNNING' },
      data: { status, errorCode, finishedAt, ...diagnosisColumns(explained) },
    });
    const outcome = closed.count > 0 ? status.toLowerCase() : 'cancelled';
    if (closed.count > 0) await this.announce(outcome as AiRunStatus);
    this.logger.info('AI fill finished', { runId: this.batch.id, outcome, stop: reason });
    return outcome;
  }

  private async failBeforeStart(
    errorCode: string,
    cellCode: AiFillCellErrorCode,
    diagnosis: AiRunDiagnosis | null = null,
  ): Promise<string> {
    const now = new Date();
    const closed = await this.prisma.aiRun.updateMany({
      where: { id: this.batch.id, status: 'PENDING' },
      data: { status: 'FAILED', errorCode, finishedAt: now, ...diagnosisColumns(diagnosis) },
    });
    await this.prisma.databaseAiFillCell.updateMany({
      where: { aiRunId: this.batch.id, status: { in: ['QUEUED', 'RUNNING'] } },
      data: { status: 'FAILED', errorCode: cellCode, finishedAt: now },
    });
    if (closed.count > 0) await this.announce('failed');
    return errorCode;
  }

  private async announce(status: AiRunStatus): Promise<void> {
    await this.dependencies.bus
      .publish({
        type: 'database.ai_fill.changed',
        workspaceId: this.batch.workspaceId,
        correlationId: this.correlationId,
        emittedAt: new Date().toISOString(),
        payload: { documentId: this.batch.databaseId, runId: this.batch.id, status },
      })
      .catch((error: unknown) => {
        this.logger.warn('Could not announce an AI fill', {
          runId: this.batch.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

/**
 * A diagnosis as the run's columns: key and arguments for every reader, the
 * German rendering for one that predates them, as a chat run writes them.
 */
function diagnosisColumns(diagnosis: AiRunDiagnosis | null): Prisma.AiRunUpdateManyMutationInput {
  if (diagnosis === null) return {};
  return {
    errorDetail: germanDiagnosis(diagnosis),
    errorDetailKey: diagnosis.key,
    errorDetailArgs: { ...diagnosis.args } as Prisma.InputJsonObject,
  };
}

/** How a batch's row ends for each reason it stopped, or for none. */
const RUN_END: Record<
  StopReason | 'done',
  { status: 'COMPLETED' | 'FAILED' | 'TIMED_OUT' | 'CANCELLED'; errorCode: string | null }
> = {
  done: { status: 'COMPLETED', errorCode: null },
  run_ended: { status: 'COMPLETED', errorCode: null },
  timed_out: { status: 'TIMED_OUT', errorCode: 'ai_timeout' },
  key_refused: { status: 'FAILED', errorCode: 'ai_key_refused' },
  model_refused: { status: 'FAILED', errorCode: 'ai_no_eligible_provider' },
  model_failed: { status: 'FAILED', errorCode: 'ai_provider_unavailable' },
  budget_exceeded: { status: 'FAILED', errorCode: 'ai_budget_exceeded' },
};

/** What a batch's model calls cost together, written once when it ends. */
class UsageTally {
  private inputTokens = 0;
  private outputTokens = 0;
  private cachedInputTokens = 0;
  /** Unknown (null) as soon as one call's provider did not report it (issue #392). */
  private reasoningTokens: number | null = 0;
  private reported: number | null = null;
  private unreported: AiUsage[] = [];
  private calls = 0;

  constructor(
    private readonly prices: {
      inputMicroUsdPerMTok: number | null;
      outputMicroUsdPerMTok: number | null;
    },
  ) {}

  add(usage: AiUsage): void {
    this.calls += 1;
    this.inputTokens += usage.inputTokens;
    this.outputTokens += usage.outputTokens;
    this.cachedInputTokens += usage.cachedInputTokens;
    this.reasoningTokens =
      this.reasoningTokens === null || usage.reasoningTokens == null
        ? null
        : this.reasoningTokens + usage.reasoningTokens;
    if (usage.providerCostMicroUsd === null) this.unreported.push(usage);
    else this.reported = (this.reported ?? 0) + usage.providerCostMicroUsd;
  }

  /** Reported where the provider said, estimated from the registry's prices where it did not. */
  costMicroUsd(): number {
    return (this.reported ?? 0) + (this.estimated() ?? 0);
  }

  private estimated(): number | null {
    if (this.unreported.length === 0) return null;
    let total = 0;
    for (const usage of this.unreported) {
      const cost = estimateCostMicroUsd(usage, this.prices);
      if (cost === null) return null;
      total += cost;
    }
    return total;
  }

  columns(): Prisma.AiRunUpdateInput {
    if (this.calls === 0) return {};
    const estimated = this.estimated();
    return {
      usage: {
        calls: this.calls,
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        cachedInputTokens: this.cachedInputTokens,
        reasoningTokens: this.reasoningTokens,
      } satisfies Prisma.InputJsonObject,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      cachedInputTokens: this.cachedInputTokens,
      reasoningTokens: this.reasoningTokens,
      // Same rule as a chat run (issue #10): the estimate only for money the
      // provider named no price for, so the two columns never count the same.
      providerCostMicroUsd: this.reported,
      estimatedCostMicroUsd: this.reported === null ? estimated : null,
    };
  }
}
