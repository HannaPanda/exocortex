import { telegramNoticeRecipients } from '@exocortex/database';

import { queueTelegramNotices } from '../../channels/notices';
import { restartLostTyping } from '../../channels/typing';

import { type MaintenanceTask } from './context';

/** A question raised longer ago than this was seen in the browser, or will be. */
const WITHIN_MS = 60 * 60 * 1000;
const BATCH = 200;

/**
 * Tells a linked chat that something waits for its person (issue #211,
 * ADR-135): every open attention item addressed to one person, raised in the
 * last hour, once (`notice-attention-<itemId>`), when that person linked a
 * chat and left `ATTENTION`/`TELEGRAM` on, which is its default. The message
 * is built when it is sent, from the item as it stands then; answering stays
 * in the browser.
 *
 * An item for anybody in a workspace (`recipientId` null) is not announced:
 * a messenger is one person's, and a question for many is not a nudge for
 * each of them. An item raised by a run that was asked over the channel is
 * not announced either, because that run's answer already says a question
 * waits (ADR-134).
 *
 * The same minute also starts the typing indicator again for a run asked
 * over a channel whose chain of indicator jobs was lost.
 */
export const notifyChannelAttention: MaintenanceTask = async (context) => {
  const { prisma, queues, payload, logger } = context;
  const now = new Date();
  const items = await prisma.attentionItem.findMany({
    where: {
      status: 'OPEN',
      recipientId: { not: null },
      createdAt: { gte: new Date(now.getTime() - WITHIN_MS) },
    },
    select: { id: true, recipientId: true, aiRunId: true },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
  });

  let queued = 0;
  if (items.length > 0) {
    const told = new Set(
      (
        await prisma.channelDelivery.findMany({
          where: { idempotencyKey: { in: items.map((item) => `notice-attention-${item.id}`) } },
          select: { idempotencyKey: true },
        })
      ).map((row) => row.idempotencyKey),
    );
    const fresh = items.filter((item) => !told.has(`notice-attention-${item.id}`));
    const wanting = new Set(
      await telegramNoticeRecipients(
        prisma,
        fresh.flatMap((item) => (item.recipientId === null ? [] : [item.recipientId])),
        'ATTENTION',
      ),
    );
    for (const item of fresh) {
      if (item.recipientId === null || !wanting.has(item.recipientId)) continue;
      if (item.aiRunId !== null) {
        const fromChannel = await prisma.channelInboundUpdate.count({
          where: { runId: item.aiRunId },
        });
        if (fromChannel > 0) continue;
      }
      queued += await queueTelegramNotices(
        { prisma, queues },
        {
          occasion: 'ATTENTION',
          userIds: [item.recipientId],
          delivery: 'notice_attention',
          key: () => `notice-attention-${item.id}`,
          subjectId: item.id,
          correlationId: payload.correlationId,
        },
      );
    }
  }

  const restarted = await restartLostTyping(
    { prisma, queues, logger },
    { now, correlationId: payload.correlationId },
  );
  if (queued + restarted > 0) {
    logger.info('Channel attention', { queued, typingRestarted: restarted });
  }
};
