import { type ChannelDeliveryJob, QUEUE_NAMES } from '@exocortex/contracts';
import { type ChannelDelivery, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { channelTranslator, conversationUrl, localeOf } from './replies';
import { type TelegramClient } from './telegram-api';
import { partsForDelivery } from './text';

/**
 * Sends one message on a channel (issue #211, ADR-134).
 *
 * Who receives it is decided now, not when it was queued: a delivery to a
 * person is sent to the chat of their link as it stands, so an unlinked chat
 * or a locked account receives nothing (`DROPPED`). A run's answer is read
 * from the run now as well, and only if the run is the person's own.
 *
 * Retries are the row's: Telegram's `retry_after` or a growing backoff, at
 * most `MAX_ATTEMPTS` tries, and a long answer continues from the first part
 * that is not out yet, so a retry never repeats what arrived.
 */

export const MAX_ATTEMPTS = 6;

/** The wait before attempt `attempt + 1` when Telegram named none: 2 s, 4 s, ... capped at 5 min. */
export function backoffMs(attempt: number): number {
  return Math.min(300_000, 2_000 * 2 ** Math.max(0, attempt - 1));
}

export interface ChannelDeliveryDependencies {
  prisma: PrismaClient;
  queues: QueueRegistry;
  /** Null without a bot token: nothing is sent, and every delivery says so. */
  telegram: TelegramClient | null;
  appUrl: string;
  logger: Logger;
  now?: () => Date;
}

/** What the person reads for a run, built from the run as it stands. */
async function runText(
  prisma: PrismaClient,
  appUrl: string,
  delivery: ChannelDelivery,
  userId: string,
): Promise<{ text: string; overflow: string } | null> {
  if (delivery.runId === null) return null;
  const run = await prisma.aiRun.findUnique({
    where: { id: delivery.runId },
    select: {
      createdById: true,
      conversationId: true,
      status: true,
      resultText: true,
    },
  });
  // A run of somebody else is never read out to this chat.
  if (run === null || run.createdById !== userId) return null;
  const t = channelTranslator(await localeOf(prisma, userId));
  const url = conversationUrl(appUrl, run.conversationId);
  const overflow = t('telegram.overflow', { url });
  const lines: string[] = [];
  if (delivery.kind === 'run_failed' || run.status === 'FAILED' || run.status === 'TIMED_OUT') {
    lines.push(
      run.status === 'TIMED_OUT'
        ? t('telegram.runTimedOut', { url })
        : t('telegram.runFailed', { url }),
    );
  } else {
    const answer = run.resultText?.trim() ?? '';
    lines.push(answer.length > 0 ? answer : t('telegram.emptyAnswer', { url }));
  }
  // A question or an approval waits in the browser (ADR-103, ADR-119); the
  // messenger only points at it.
  const open = await prisma.attentionItem.count({
    where: { aiRunId: delivery.runId, status: 'OPEN' },
  });
  if (open > 0) lines.push(t('telegram.questionOpen', { url }));
  return { text: lines.join('\n\n'), overflow };
}

export function createChannelDeliveryProcessor(dependencies: ChannelDeliveryDependencies) {
  const { prisma, queues, logger } = dependencies;
  const now = (): Date => dependencies.now?.() ?? new Date();

  async function end(
    id: string,
    status: 'SENT' | 'FAILED' | 'DROPPED',
    lastError: string | null,
  ): Promise<void> {
    await prisma.channelDelivery.update({
      where: { id },
      data: {
        status,
        lastError,
        // The bot's own sentence is not kept once it is out or given up.
        text: null,
        ...(status === 'SENT' ? { sentAt: now() } : {}),
      },
    });
  }

  return async ({ payload }: { payload: ChannelDeliveryJob }): Promise<void> => {
    const delivery = await prisma.channelDelivery.findUnique({ where: { id: payload.deliveryId } });
    if (delivery === null || delivery.status !== 'PENDING') return;

    if (dependencies.telegram === null) {
      await end(delivery.id, 'FAILED', 'channel_unconfigured');
      return;
    }

    let chatId: string;
    if (delivery.userId !== null) {
      const binding = await prisma.channelBinding.findUnique({
        where: { userId_channel: { userId: delivery.userId, channel: delivery.channel } },
        select: { externalChatId: true, user: { select: { disabledAt: true } } },
      });
      if (binding === null) {
        await end(delivery.id, 'DROPPED', 'not_linked');
        return;
      }
      if (binding.user.disabledAt !== null) {
        await end(delivery.id, 'DROPPED', 'account_locked');
        return;
      }
      chatId = binding.externalChatId;
    } else if (delivery.externalChatId !== null) {
      chatId = delivery.externalChatId;
    } else {
      await end(delivery.id, 'DROPPED', 'no_target');
      return;
    }

    let parts: string[];
    if (delivery.kind === 'reply') {
      parts = partsForDelivery(delivery.text ?? '', '');
    } else {
      const built =
        delivery.userId === null
          ? null
          : await runText(prisma, dependencies.appUrl, delivery, delivery.userId);
      if (built === null) {
        await end(delivery.id, 'DROPPED', 'run_unreadable');
        return;
      }
      parts = partsForDelivery(built.text, built.overflow);
    }
    if (parts.length === 0) {
      await end(delivery.id, 'DROPPED', 'empty');
      return;
    }

    let sent = delivery.partsSent;
    while (sent < parts.length) {
      const result = await dependencies.telegram.sendMessage({ chatId, text: parts[sent]! });
      if (result.ok) {
        sent += 1;
        await prisma.channelDelivery.update({
          where: { id: delivery.id },
          data: { partsSent: sent },
        });
        continue;
      }
      const attempts = delivery.attempts + 1;
      if (!result.retry || attempts >= MAX_ATTEMPTS) {
        await prisma.channelDelivery.update({
          where: { id: delivery.id },
          data: { attempts },
        });
        await end(delivery.id, 'FAILED', result.reason);
        logger.warn('Channel delivery given up', {
          deliveryId: delivery.id,
          reason: result.reason,
          attempts,
        });
        return;
      }
      const delay = result.retryAfterMs ?? backoffMs(attempts);
      await prisma.channelDelivery.update({
        where: { id: delivery.id },
        data: { attempts, lastError: result.reason },
      });
      await queues.enqueue(
        QUEUE_NAMES.channelDelivery,
        { correlationId: payload.correlationId, deliveryId: delivery.id },
        { delay },
      );
      logger.info('Channel delivery deferred', {
        deliveryId: delivery.id,
        reason: result.reason,
        attempts,
        delayMs: delay,
      });
      return;
    }
    await end(delivery.id, 'SENT', null);
  };
}
