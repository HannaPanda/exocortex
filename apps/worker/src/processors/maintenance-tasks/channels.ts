import { QUEUE_NAMES } from '@exocortex/contracts';

import { queueReply } from '../../channels/replies';

import { DAY_MS, type MaintenanceContext, type MaintenanceTask } from './context';

/** A received message still `PENDING` this long had its job lost. */
const LOST_JOB_AFTER_MS = 2 * 60 * 1000;
/** A message `PROCESSING` this long was being posted by a worker that stopped. */
const STOPPED_POST_AFTER_MS = 5 * 60 * 1000;
/** A run that ended this long ago and was never answered on its channel is answered now. */
const UNANSWERED_RUN_AFTER_MS = 2 * 60 * 1000;
/** A delivery still `PENDING` this long had its job lost (a deferred one waits at most five minutes). */
const STALE_DELIVERY_AFTER_MS = 15 * 60 * 1000;
/** How far back an unanswered run is still worth a message. */
const UNANSWERED_RUN_WITHIN_MS = DAY_MS;

/** Processed messages and finished deliveries are ids and codes; kept a month for questions. */
const RECORD_RETENTION_MS = 30 * DAY_MS;
/** The channel's audit trail is kept about a year, like the tool usage tally. */
const EVENT_RETENTION_MS = 400 * DAY_MS;

interface Sweep {
  context: MaintenanceContext;
  now: number;
  correlationId: string;
}

/** 1. A message the webhook stored but whose job never ran is queued again. */
async function requeueLost({ context, now, correlationId }: Sweep): Promise<number> {
  const lost = await context.prisma.channelInboundUpdate.findMany({
    where: { status: 'PENDING', receivedAt: { lt: new Date(now - LOST_JOB_AFTER_MS) } },
    select: { id: true },
    take: 100,
  });
  for (const row of lost) {
    await context.queues.enqueue(QUEUE_NAMES.channelInbound, {
      correlationId,
      kind: 'update',
      updateRowId: row.id,
    });
  }
  return lost.length;
}

/**
 * 2. A message a worker was posting when it stopped is settled from the
 * conversation: a run of the person's started after it means it arrived;
 * otherwise it waits to be posted again. That is what keeps a restart from
 * posting a message twice or dropping it.
 */
async function settleInterrupted({ context, now }: Sweep): Promise<number> {
  const { prisma } = context;
  const stopped = await prisma.channelInboundUpdate.findMany({
    where: { status: 'PROCESSING', processedAt: { lt: new Date(now - STOPPED_POST_AFTER_MS) } },
    select: { id: true, conversationId: true, userId: true, processedAt: true },
    take: 100,
  });
  for (const row of stopped) {
    const run =
      row.conversationId === null || row.processedAt === null || row.userId === null
        ? null
        : await prisma.aiRun.findFirst({
            where: {
              conversationId: row.conversationId,
              createdById: row.userId,
              createdAt: { gte: row.processedAt },
            },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          });
    await prisma.channelInboundUpdate.update({
      where: { id: row.id },
      data:
        run === null
          ? { status: 'WAITING', outcome: 'post_interrupted' }
          : { status: 'DONE', outcome: 'posted', runId: run.id, text: null, fileName: null },
    });
  }
  return stopped.length;
}

/**
 * 3. Messages waiting behind a run are posted once it is over. The run's own
 * end queues that too; this is the net under it, and it drops what waits for
 * a link that is gone.
 */
async function drainWaiting({ context, correlationId }: Sweep): Promise<number> {
  const { prisma, queues } = context;
  const waiting = await prisma.channelInboundUpdate.findMany({
    where: { status: 'WAITING' },
    distinct: ['externalUserId'],
    select: { externalUserId: true },
    take: 100,
  });
  for (const { externalUserId } of waiting) {
    const binding = await prisma.channelBinding.findUnique({
      where: { channel_externalUserId: { channel: 'TELEGRAM', externalUserId } },
      select: { id: true },
    });
    if (binding === null) {
      await prisma.channelInboundUpdate.updateMany({
        where: { externalUserId, status: 'WAITING' },
        data: {
          status: 'IGNORED',
          outcome: 'unlinked',
          text: null,
          fileName: null,
          processedAt: new Date(),
        },
      });
      continue;
    }
    await queues.enqueue(QUEUE_NAMES.channelInbound, {
      correlationId,
      kind: 'drain',
      bindingId: binding.id,
    });
  }
  return waiting.length;
}

/** Whether a run is over, long enough ago, in a way the channel answers. */
function answerable(
  run: { status: string; finishedAt: Date | null } | null,
  now: number,
): run is { status: string; finishedAt: Date } {
  if (run === null || run.finishedAt === null) return false;
  if (run.status === 'PENDING' || run.status === 'RUNNING' || run.status === 'CANCELLED') {
    return false;
  }
  return run.finishedAt.getTime() <= now - UNANSWERED_RUN_AFTER_MS;
}

/**
 * 4. A run a channel message started that ended without its answer being
 * queued (it failed before the run loop wrote its end) is answered now.
 */
async function answerForgottenRuns({ context, now, correlationId }: Sweep): Promise<void> {
  const { prisma, queues } = context;
  const started = await prisma.channelInboundUpdate.findMany({
    where: {
      status: 'DONE',
      runId: { not: null },
      processedAt: { gte: new Date(now - UNANSWERED_RUN_WITHIN_MS) },
    },
    distinct: ['runId'],
    select: { runId: true },
    take: 200,
  });
  for (const { runId } of started) {
    if (runId === null) continue;
    const answered = await prisma.channelDelivery.count({
      where: { idempotencyKey: `run-${runId}` },
    });
    if (answered > 0) continue;
    const run = await prisma.aiRun.findUnique({
      where: { id: runId },
      select: { status: true, createdById: true, finishedAt: true },
    });
    if (!answerable(run, now) || run === null) continue;
    await queueReply(
      { prisma, queues },
      {
        key: `run-${runId}`,
        target: { userId: run.createdById },
        text: '',
        kind: run.status === 'COMPLETED' ? 'run_answer' : 'run_failed',
        runId,
        correlationId,
      },
    );
  }
}

/**
 * 5. A delivery whose job was lost is queued again; one a day old is given
 * up, because an answer that late is news to nobody. The processor reads the
 * row's own status, so a second job for a delivery still on its way finds it
 * sent and does nothing.
 */
async function resendStale({ context, now, correlationId }: Sweep): Promise<void> {
  const { prisma, queues } = context;
  const stale = await prisma.channelDelivery.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lt: new Date(now - STALE_DELIVERY_AFTER_MS), gte: new Date(now - DAY_MS) },
    },
    select: { id: true },
    take: 100,
  });
  for (const delivery of stale) {
    await queues.enqueue(QUEUE_NAMES.channelDelivery, { correlationId, deliveryId: delivery.id });
  }
  await prisma.channelDelivery.updateMany({
    where: { status: 'PENDING', createdAt: { lt: new Date(now - DAY_MS) } },
    data: { status: 'FAILED', lastError: 'expired', text: null },
  });
}

/**
 * 6. Old rows go: processed messages and finished deliveries after 30 days,
 * expired pairing codes and dead approval buttons at once, the audit trail
 * after 400 days.
 */
async function prune({ context, now }: Sweep): Promise<Record<string, number>> {
  const { prisma } = context;
  const recordsBefore = new Date(now - RECORD_RETENTION_MS);
  const updates = await prisma.channelInboundUpdate.deleteMany({
    where: { status: { in: ['DONE', 'IGNORED', 'FAILED'] }, receivedAt: { lt: recordsBefore } },
  });
  const deliveries = await prisma.channelDelivery.deleteMany({
    where: { status: { in: ['SENT', 'FAILED', 'DROPPED'] }, createdAt: { lt: recordsBefore } },
  });
  const codes = await prisma.channelPairingCode.deleteMany({
    where: { expiresAt: { lt: new Date(now) } },
  });
  const events = await prisma.channelEvent.deleteMany({
    where: { createdAt: { lt: new Date(now - EVENT_RETENTION_MS) } },
  });
  // Approval buttons (ADR-137) that can answer nothing any more: expired, or
  // under an item settled meanwhile. A press would be refused either way;
  // deleting them keeps the table to live buttons.
  const buttons = await prisma.channelApprovalButton.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: new Date(now) } }, { attentionItem: { status: { not: 'OPEN' } } }],
    },
  });
  return {
    prunedUpdates: updates.count,
    prunedDeliveries: deliveries.count,
    prunedCodes: codes.count,
    prunedEvents: events.count,
    prunedButtons: buttons.count,
  };
}

/**
 * Keeps the messaging channels moving and small (issue #211, ADR-134); the
 * six steps are the functions above, in order.
 */
export const sweepChannels: MaintenanceTask = async (context) => {
  const now = Date.now();
  const sweep: Sweep = { context, now, correlationId: `sweep-channels-${now}` };

  await context.reportProgress(10, 'requeueingChannelMessages');
  const requeued = await requeueLost(sweep);
  const interrupted = await settleInterrupted(sweep);
  await context.reportProgress(40, 'drainingChannelMessages');
  const waitingLinks = await drainWaiting(sweep);
  await context.reportProgress(60, 'answeringChannelRuns');
  await answerForgottenRuns(sweep);
  await resendStale(sweep);
  await context.reportProgress(80, 'pruningChannelRecords');
  const pruned = await prune(sweep);
  await context.reportProgress(100, 'done');

  const touched = requeued + interrupted + Object.values(pruned).reduce((a, b) => a + b, 0);
  if (touched > 0) {
    context.logger.info('Channel sweep', { requeued, interrupted, waitingLinks, ...pruned });
  }
};
