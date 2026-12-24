import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { type ApiEnv } from '@exocortex/config';
import {
  attentionResolutionSchema,
  CALL_APPROVAL_LIFETIME_MS,
  CALL_APPROVAL_LOST_MS,
  CALL_APPROVAL_WAIT_MS,
  callApprovalEnded,
  type CallApprovalRunResult,
  callApprovalRunResultSchema,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError, RedisEventBus } from '@exocortex/queue';

import { runWithRequestContext } from '../common/correlation';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { RealtimeService } from '../realtime/realtime.service';

import { AttentionCarryOnService } from './attention-carry-on.service';

/** A call the sweep ended, and the Telegram press it came from, if any. */
interface Ended {
  id: string;
  workspaceId: string;
  notice: string | null;
}

/** How often ended calls nobody carried on, and calls nobody took, are looked for. */
const SWEEP_INTERVAL_MS = 60_000;
/** An ended call this long after its answer is no longer carried on by the sweep. */
const CARRY_ON_HORIZON_MS = CALL_APPROVAL_LIFETIME_MS;
const SWEEP_BATCH = 50;

/**
 * The API's half of an approved call (issues #427 and #441, ADR-141).
 *
 * The API never runs a tool outside its own routes, and the client for an
 * external server lives in the worker (ADR-086), so the call is run there:
 * the answer marks it `pending` in the statement that settles the item, and
 * this hands the item's id to the `approved-call` queue. The browser's answer
 * waits for the outcome (`run`), up to `CALL_APPROVAL_WAIT_MS`, so its card
 * says what happened; a Telegram press and a signed decision of the app do not
 * wait (`start`), so neither is held up by a slow server (issues #441, #438).
 *
 * Either way the chat or the work item goes on once the call has ended, and
 * not before: `AttentionCarryOnService` holds a run's answers back while one
 * of its approved calls is still on its way. Three things notice the end,
 * because each alone can miss: the answer that waited, the worker's
 * `call_ended` on the bus, and a sweep every minute, which also gives up on a
 * call nobody took in time (`not_started`) or nobody brought back (`lost`).
 * Carrying on is idempotent and serialized per run, so the three never post
 * twice.
 */
@Injectable()
export class CallApprovalsService implements OnModuleInit, OnModuleDestroy {
  private bus: RedisEventBus | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(API_ENV) private readonly env: Pick<ApiEnv, 'REDIS_URL'>,
    private readonly carrying: AttentionCarryOnService,
    private readonly realtime: RealtimeService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.bus = new RedisEventBus({ redisUrl: this.env.REDIS_URL, logger: this.logger });
    await this.bus.subscribe(async (event) => {
      if (event.type !== 'attention.changed' || event.payload.action !== 'call_ended') return;
      for (const id of event.payload.attentionItemIds) {
        await this.afterCallEndedQuietly(id, event.correlationId);
      }
    });
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.bus?.close();
    this.bus = null;
  }

  /**
   * Hands an approved call to the worker the way its answer arrived. The
   * browser's answer waits for it, so the card says what happened; a
   * Telegram press (issue #441) and the app's signed decision (issue #438) do
   * not, and nobody has to: the chat or the
   * work goes on when the call ends, whoever learns of it first.
   */
  async handOver(
    attentionItemId: string,
    answer: { via: string; correlationId: string; channelUpdateRowId?: string },
  ): Promise<void> {
    if (answer.via === 'approval_button' || answer.via === 'app_signature') {
      await this.start(attentionItemId, answer.correlationId, answer.channelUpdateRowId);
    } else {
      await this.run(attentionItemId, answer.correlationId);
    }
  }

  /** Runs the approved call in the worker and answers what became of it, waiting up to the limit. */
  async run(attentionItemId: string, correlationId: string): Promise<CallApprovalRunResult> {
    try {
      const raw = await this.queues.enqueueAndWait(
        QUEUE_NAMES.approvedCall,
        { correlationId, attentionItemId },
        { timeoutMs: CALL_APPROVAL_WAIT_MS },
      );
      return callApprovalRunResultSchema.parse(raw);
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) {
        this.logger.warn('An approved call failed in the worker', {
          attentionItemId,
          correlationId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      // Taken back unless the worker already holds it: then it never runs.
      if (await this.giveUp(attentionItemId))
        return { outcome: 'not_started', code: 'not_started' };
      // Still running: the chat goes on when it ends (issue #441).
      return { outcome: 'running', code: null };
    }
  }

  /**
   * Hands the approved call to the worker without waiting (issue #441): a
   * Telegram press is answered at once, and the notice it was pressed under
   * is drawn again when the call ends. A call that cannot even be queued is
   * not started, so the chat hears so instead of waiting for nothing.
   */
  async start(
    attentionItemId: string,
    correlationId: string,
    channelUpdateRowId: string | undefined,
  ): Promise<void> {
    if (channelUpdateRowId !== undefined) {
      // Kept beside the outcome, so the sweep can still redraw the notice
      // when no worker ever reports back. Never shown to a reader.
      await this.prisma.$executeRaw`
        UPDATE "attention_item"
           SET "resolution" = "resolution" || ${JSON.stringify({ callNotice: channelUpdateRowId })}::jsonb
         WHERE "id" = ${attentionItemId}`;
    }
    try {
      await this.queues.enqueue(QUEUE_NAMES.approvedCall, {
        correlationId,
        attentionItemId,
        ...(channelUpdateRowId === undefined ? {} : { channelUpdateRowId }),
      });
    } catch (error) {
      this.logger.warn('An approved call could not be queued', {
        attentionItemId,
        correlationId,
        reason: error instanceof Error ? error.message : String(error),
      });
      await this.giveUp(attentionItemId);
    }
  }

  /** `pending` to `not_started`, once: a call nobody took never runs. */
  private async giveUp(attentionItemId: string): Promise<boolean> {
    const withdrawn = await this.prisma.$executeRaw`
      UPDATE "attention_item"
         SET "resolution" = "resolution" || '{"callOutcome":"not_started","callCode":"not_started"}'::jsonb
       WHERE "id" = ${attentionItemId}
         AND "resolution"->>'callOutcome' = 'pending'`;
    return withdrawn === 1;
  }

  /**
   * The call ended: the chat or the work it was asked for goes on with what
   * became of it, unless that already happened. Never throws: whoever calls
   * this is not waiting for it, and the sweep tries again.
   */
  async afterCallEndedQuietly(attentionItemId: string, correlationId: string): Promise<void> {
    try {
      await runWithRequestContext({ correlationId }, () =>
        this.afterCallEnded(attentionItemId, correlationId),
      );
    } catch (error) {
      this.logger.error('Carrying on after an approved call failed', error, { attentionItemId });
    }
  }

  private async afterCallEnded(attentionItemId: string, correlationId: string): Promise<void> {
    const row = await this.prisma.attentionItem.findUnique({
      where: { id: attentionItemId },
      select: {
        id: true,
        workspaceId: true,
        blocking: true,
        workItemId: true,
        settledById: true,
        settledByKind: true,
        resolution: true,
        aiRun: { select: { conversationId: true, createdById: true } },
      },
    });
    if (row?.settledById == null || row.settledByKind !== 'HUMAN') return;
    const facts = attentionResolutionSchema.safeParse(row.resolution);
    if (!facts.success || !callApprovalEnded(facts.data.callOutcome)) return;
    if (facts.data.resumedRunId !== undefined || facts.data.resumeError !== undefined) return;
    await this.carrying.afterSettled({
      item: {
        id: row.id,
        workspaceId: row.workspaceId,
        blocking: row.blocking,
        workItemId: row.workItemId,
        aiRun: row.aiRun,
      },
      // The person who decided; only they carry a chat on (issue #420).
      actor: { kind: 'human', userId: row.settledById, agentLabel: null },
      correlationId,
    });
  }

  /**
   * Tells every open view and the Telegram notice that still says "läuft"
   * what became of a call the sweep ended. Each on its own: the outcome is
   * committed already, and one failure must not cost the next row its notice.
   */
  private async announceGivenUp(row: Ended): Promise<void> {
    try {
      await this.realtime.emit('attention.changed', row.workspaceId, 'call-sweep', {
        attentionItemIds: [row.id],
        action: 'call_ended',
      });
      if (row.notice !== null) {
        await this.queues.enqueue(QUEUE_NAMES.channelInbound, {
          correlationId: 'call-sweep',
          kind: 'approval_notice',
          updateRowId: row.notice,
          attentionItemId: row.id,
        });
      }
    } catch (error) {
      this.logger.warn('Announcing a call the sweep ended failed', {
        attentionItemId: row.id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The net under the bus: calls nobody took within the wait are not started,
   * calls nobody brought back are lost, and ended calls nobody carried on are
   * carried on now. Only an item that holds its run (`blocking`) is carried
   * on at all, and the newest first, so an item that never will be (its
   * work closed meanwhile) cannot keep the ones behind it waiting.
   */
  async sweep(options: { now?: Date; workspaceId?: string } = {}): Promise<void> {
    const now = options.now ?? new Date();
    // Only one workspace's, for a suite that shares its database with others.
    const scope =
      options.workspaceId === undefined
        ? Prisma.empty
        : Prisma.sql`AND "workspaceId" = ${options.workspaceId}`;
    try {
      const waitedOut = new Date(now.getTime() - CALL_APPROVAL_WAIT_MS);
      const lostSince = new Date(now.getTime() - CALL_APPROVAL_LOST_MS);
      const horizon = new Date(now.getTime() - CARRY_ON_HORIZON_MS);
      const given = await this.prisma.$queryRaw<Ended[]>`
        UPDATE "attention_item"
           SET "resolution" = "resolution" || '{"callOutcome":"not_started","callCode":"not_started"}'::jsonb
         WHERE "status" = 'RESOLVED'
           AND "resolution"->>'callOutcome' = 'pending'
           AND "settledAt" < ${waitedOut}
           ${scope}
         RETURNING "id", "workspaceId", "resolution"->>'callNotice' AS "notice"`;
      const lost = await this.prisma.$queryRaw<Ended[]>`
        UPDATE "attention_item"
           SET "resolution" = "resolution" || '{"callOutcome":"lost","callCode":"lost"}'::jsonb
         WHERE "status" = 'RESOLVED'
           AND "resolution"->>'callOutcome' = 'running'
           AND "settledAt" < ${lostSince}
           ${scope}
         RETURNING "id", "workspaceId", "resolution"->>'callNotice' AS "notice"`;
      for (const row of [...given, ...lost]) await this.announceGivenUp(row);
      const ended = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "attention_item"
         WHERE "status" = 'RESOLVED'
           AND "blocking" = true
           AND "aiRunId" IS NOT NULL
           AND "subject"->>'kind' = 'call'
           AND "resolution"->>'callOutcome' IN ('executed', 'failed', 'refused', 'not_started', 'lost')
           AND NOT ("resolution" ? 'resumedRunId')
           AND NOT ("resolution" ? 'resumeError')
           AND "settledAt" > ${horizon}
           ${scope}
         ORDER BY "settledAt" DESC
         LIMIT ${SWEEP_BATCH}`;
      for (const row of ended) await this.afterCallEndedQuietly(row.id, `call-sweep-${row.id}`);
    } catch (error) {
      this.logger.warn('Approved call sweep failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
