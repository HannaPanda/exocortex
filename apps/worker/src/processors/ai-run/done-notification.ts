import { AI_RUN_NOTIFY_AFTER_MS, type PushDeliveryJob, QUEUE_NAMES } from '@exocortex/contracts';
import { type AiRun, type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type QueueRegistry } from '@exocortex/queue';

import { queueTelegramNotices } from '../../channels/notices';
import { announceRunToChannel } from '../../channels/run-end';
import { type AiRunDependencies } from '../ai-run';

import { writeOutcome } from './completion';

/**
 * A finished AI chat answer, announced on the push channel (issue #320).
 *
 * The open tab announces it itself while it is out of sight; this is the
 * other half, for a closed tab and the person's other devices. Whether a
 * device hears it is the device's own `AI_RUN` kind (ADR-048, ADR-052), and
 * the service worker stays silent while a window of the app is visible on
 * that device, because somebody who is looking needs no nudge.
 *
 * The notification names the chat and never the answer: a lock screen is
 * read by whoever holds the phone.
 */

type EndedStatus = 'COMPLETED' | 'FAILED' | 'TIMED_OUT' | 'CANCELLED';

export type DoneRun = Pick<
  AiRun,
  'id' | 'kind' | 'createdAt' | 'createdById' | 'conversationId' | 'workItemId' | 'evalAttemptId'
>;

/**
 * Whether this ending is worth a nudge at all: a chat run somebody started
 * by writing a message, that ended by itself (a cancellation was the
 * person's own act), after long enough to have looked away. A work item's,
 * a workflow's or an eval's run has its own places that report it.
 */
export function shouldAnnounceRunEnd(run: DoneRun, status: EndedStatus, now: Date): boolean {
  if (status === 'CANCELLED') return false;
  if (run.kind !== 'CHAT' || run.conversationId === null) return false;
  if (run.workItemId !== null || run.evalAttemptId !== null) return false;
  return now.getTime() - run.createdAt.getTime() >= AI_RUN_NOTIFY_AFTER_MS;
}

/**
 * Queues the push, when somebody has a device listening for it. Never
 * throws: a notification that could not be queued must not turn a finished
 * answer into a failed run.
 */
export async function announceRunEnd(input: {
  prisma: PrismaClient;
  queues: QueueRegistry;
  appUrl: string | null;
  run: DoneRun;
  status: EndedStatus;
  correlationId: string;
  logger: { warn: (message: string, context?: Record<string, unknown>) => void };
}): Promise<void> {
  const { prisma, queues, run, status } = input;
  if (!shouldAnnounceRunEnd(run, status, new Date())) return;
  const conversationId = run.conversationId;
  if (conversationId === null) return;
  try {
    // Asked before anything is built, so a person without a listening
    // device costs one indexed count and no job.
    const listening = await prisma.pushSubscription.count({
      where: { userId: run.createdById, kinds: { has: 'AI_RUN' } },
    });
    if (listening === 0) return;

    const [user, conversation] = await Promise.all([
      prisma.user.findUnique({ where: { id: run.createdById }, select: { locale: true } }),
      prisma.aiConversation.findUnique({
        where: { id: conversationId },
        select: { title: true, document: { select: { title: true } } },
      }),
    ]);
    const t = serverTranslator(resolveLocale({ preference: user?.locale ?? null }), 'push');
    const chatTitle = conversation?.title?.trim() ?? '';
    const pageTitle = conversation?.document?.title.trim() ?? '';
    const base = input.appUrl?.replace(/\/$/, '') ?? null;

    const job: Omit<PushDeliveryJob, 'correlationId'> = {
      userId: run.createdById,
      kind: 'AI_RUN',
      notification: {
        title: status === 'COMPLETED' ? t('aiRun.doneTitle') : t('aiRun.failedTitle'),
        body: (chatTitle || pageTitle || t('aiRun.untitled')).slice(0, 500),
        // The chat area continues the conversation in the panel on its own
        // page, which is the one address that reaches the chat itself.
        url: base === null ? null : `${base}/chats?fortsetzen=${conversationId}`,
        // The same tag the open tab uses, so a device that hears both
        // shows one line rather than two.
        tag: `ai-run:${conversationId}`,
      },
    };
    await queues.enqueue(QUEUE_NAMES.push, { correlationId: input.correlationId, ...job });
  } catch (error) {
    input.logger.warn('Could not queue the push for a finished AI run', {
      runId: run.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The same occasion in the person's linked Telegram chat, when they switched
 * `AI_RUN` on there (issue #211, ADR-135): the chat's name and a link, built
 * when it is sent. A run asked over Telegram is skipped, because its answer
 * goes to the chat anyway (ADR-134). Never throws.
 */
export async function announceRunEndToTelegram(input: {
  prisma: PrismaClient;
  queues: QueueRegistry;
  run: DoneRun;
  status: EndedStatus;
  correlationId: string;
  logger: { warn: (message: string, context?: Record<string, unknown>) => void };
}): Promise<void> {
  const { prisma, queues, run, status } = input;
  if (!shouldAnnounceRunEnd(run, status, new Date())) return;
  try {
    const fromChannel = await prisma.channelInboundUpdate.count({ where: { runId: run.id } });
    if (fromChannel > 0) return;
    await queueTelegramNotices(
      { prisma, queues },
      {
        occasion: 'AI_RUN',
        userIds: [run.createdById],
        delivery: 'notice_run',
        key: () => `notice-run-${run.id}`,
        runId: run.id,
        correlationId: input.correlationId,
      },
    );
  } catch (error) {
    input.logger.warn('Could not queue the Telegram notice for a finished AI run', {
      runId: run.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The run's terminal write, then the push about it. After the write, so a
 * device is never told about an answer the chat cannot show yet; and only
 * when this write was the one that ended the run.
 */
export async function endRun(
  input: Omit<Parameters<typeof writeOutcome>[0], 'prisma' | 'bus'> & {
    dependencies: Pick<AiRunDependencies, 'prisma' | 'bus' | 'queues' | 'appUrl'>;
  },
): Promise<void> {
  const { dependencies, ...rest } = input;
  const { prisma, bus, queues } = dependencies;
  const ended = await writeOutcome({ ...rest, prisma, bus });
  if (ended === null) return;
  await announceRunEnd({
    prisma,
    queues,
    appUrl: dependencies.appUrl ?? null,
    run: input.run,
    status: ended,
    correlationId: input.payload.correlationId,
    logger: input.logger,
  });
  await announceRunEndToTelegram({
    prisma,
    queues,
    run: input.run,
    status: ended,
    correlationId: input.payload.correlationId,
    logger: input.logger,
  });
  // The messenger the question came from, if it came from one (issue #211).
  await announceRunToChannel({
    prisma,
    queues,
    run: input.run,
    status: ended,
    correlationId: input.payload.correlationId,
    logger: input.logger,
  });
}
