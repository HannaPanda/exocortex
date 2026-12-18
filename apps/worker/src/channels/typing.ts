import { QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { type TelegramClient } from './telegram-api';

/**
 * "typing..." in the chat while a run asked over Telegram works (issue #211,
 * ADR-135).
 *
 * Telegram shows a chat action for about five seconds, so it has to be sent
 * again and again. That is a chain of small jobs on `channel-inbound`, each
 * one beat: it checks that the run is still open, sends the action, and
 * queues the next beat `TYPING_INTERVAL_MS` later. Nothing of it runs inside
 * the run, so it can never slow one down; a failed action is counted and
 * otherwise ignored.
 *
 * A chain lives in Redis, so a worker restart does not end it. Two chains for
 * one chat (a restart racing the sweep, two jobs for one start) would double
 * the calls, so each beat first claims the link (`typingRunId`, `typingAt`):
 * a beat that finds the link claimed for this run within the last
 * `CLAIM_GAP_MS` ends its chain. The run's end stops the chain at its next
 * beat, and so does `TYPING_MAX_MS` whatever the run does, so no chain runs
 * for ever. `notify-channel-attention` starts a chain again for an open run
 * whose link has not been claimed for `TYPING_LOST_AFTER_MS`.
 */

/** Telegram shows the action about five seconds; a beat comes a little earlier. */
export const TYPING_INTERVAL_MS = 4_500;
/** A beat that finds the link claimed more recently than this leaves it to that chain. */
export const CLAIM_GAP_MS = 3_000;
/** However long a run takes, nobody is shown "typing" for longer than this. */
export const TYPING_MAX_MS = 30 * 60 * 1000;
/** A chain not heard from this long was lost and may be started again. */
export const TYPING_LOST_AFTER_MS = 20_000;

const OPEN = new Set(['PENDING', 'RUNNING']);

let failedActions = 0;

/** How many chat actions failed since the worker started; only ever counted. */
export function typingFailures(): number {
  return failedActions;
}

/** Starts a chain for a run asked over the channel. Never throws. */
export async function startTyping(
  dependencies: { queues: QueueRegistry; logger: Pick<Logger, 'debug'> },
  input: { bindingId: string; runId: string; correlationId: string },
): Promise<void> {
  try {
    await dependencies.queues.enqueue(QUEUE_NAMES.channelInbound, {
      correlationId: input.correlationId,
      kind: 'typing',
      bindingId: input.bindingId,
      runId: input.runId,
    });
  } catch (error) {
    dependencies.logger.debug('Could not start the typing indicator', {
      runId: input.runId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** One beat of the chain; see the module comment. */
export async function typingBeat(
  dependencies: {
    prisma: PrismaClient;
    queues: QueueRegistry;
    telegram: TelegramClient | null;
    logger: Pick<Logger, 'debug'>;
  },
  input: { bindingId: string; runId: string; correlationId: string; now: Date },
): Promise<'sent' | 'failed' | 'stopped' | 'claimed_elsewhere'> {
  const { prisma, queues, telegram } = dependencies;
  if (telegram === null) return 'stopped';
  const now = input.now.getTime();
  const binding = await prisma.channelBinding.findUnique({
    where: { id: input.bindingId },
    select: {
      userId: true,
      externalChatId: true,
      typingRunId: true,
      user: { select: { disabledAt: true } },
    },
  });
  if (binding === null || binding.user.disabledAt !== null) return 'stopped';
  const run = await prisma.aiRun.findUnique({
    where: { id: input.runId },
    select: { status: true, createdAt: true, createdById: true },
  });
  const over =
    run === null ||
    run.createdById !== binding.userId ||
    !OPEN.has(run.status) ||
    now - run.createdAt.getTime() > TYPING_MAX_MS;
  if (over) {
    if (binding.typingRunId === input.runId) {
      await prisma.channelBinding.updateMany({
        where: { id: input.bindingId, typingRunId: input.runId },
        data: { typingRunId: null, typingAt: null },
      });
    }
    return 'stopped';
  }
  const claimed = await prisma.channelBinding.updateMany({
    where: {
      id: input.bindingId,
      OR: [
        { typingAt: null },
        { typingRunId: null },
        { typingAt: { lt: new Date(now - CLAIM_GAP_MS) } },
        { typingRunId: { not: input.runId } },
      ],
    },
    data: { typingRunId: input.runId, typingAt: input.now },
  });
  if (claimed.count === 0) return 'claimed_elsewhere';

  const result = await telegram.sendChatAction({
    chatId: binding.externalChatId,
    action: 'typing',
  });
  let delay = TYPING_INTERVAL_MS;
  if (!result.ok) {
    failedActions += 1;
    dependencies.logger.debug('Chat action failed', {
      reason: result.reason,
      failedSinceStart: failedActions,
    });
    // Telegram asked for a pause: the next beat waits at least that long.
    if (result.retry && result.retryAfterMs !== null) {
      delay = Math.max(TYPING_INTERVAL_MS, result.retryAfterMs);
    }
  }
  await queues.enqueue(
    QUEUE_NAMES.channelInbound,
    {
      correlationId: input.correlationId,
      kind: 'typing',
      bindingId: input.bindingId,
      runId: input.runId,
    },
    { delay },
  );
  return result.ok ? 'sent' : 'failed';
}

/**
 * Starts the chain again for every open run a channel message started whose
 * link has not been claimed recently: the net under a lost job. Answers how
 * many chains it started.
 */
export async function restartLostTyping(
  dependencies: { prisma: PrismaClient; queues: QueueRegistry; logger: Pick<Logger, 'debug'> },
  input: { now: Date; correlationId: string },
): Promise<number> {
  const { prisma } = dependencies;
  const now = input.now.getTime();
  const started = await prisma.channelInboundUpdate.findMany({
    where: {
      status: 'DONE',
      runId: { not: null },
      userId: { not: null },
      processedAt: { gte: new Date(now - TYPING_MAX_MS) },
    },
    distinct: ['runId'],
    select: { runId: true, userId: true },
    take: 50,
  });
  let restarted = 0;
  for (const row of started) {
    if (row.runId === null || row.userId === null) continue;
    const run = await prisma.aiRun.findUnique({
      where: { id: row.runId },
      select: { status: true, createdAt: true },
    });
    if (run === null || !OPEN.has(run.status) || now - run.createdAt.getTime() > TYPING_MAX_MS) {
      continue;
    }
    const binding = await prisma.channelBinding.findUnique({
      where: { userId_channel: { userId: row.userId, channel: 'TELEGRAM' } },
      select: { id: true, typingAt: true },
    });
    if (binding === null) continue;
    if (binding.typingAt !== null && now - binding.typingAt.getTime() < TYPING_LOST_AFTER_MS) {
      continue;
    }
    await startTyping(dependencies, {
      bindingId: binding.id,
      runId: row.runId,
      correlationId: input.correlationId,
    });
    restarted += 1;
  }
  return restarted;
}
