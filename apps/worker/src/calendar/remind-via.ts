import { createHash, randomUUID } from 'node:crypto';

import { QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { noticeHtml, queueTelegramNotices } from '../channels/notices';
import { channelTranslator, localeOf } from '../channels/replies';

/** One reminder, as the calendar sweeps build it for the owner. */
export interface ReminderNotification {
  userId: string;
  title: string;
  body: string;
  url: string;
  tag: string;
}

/**
 * Hands a due reminder to every channel the deployment has (issue #30,
 * issue #211, ADR-048, ADR-135): push to the owner's devices that list
 * `CALENDAR`, and the owner's linked Telegram chat when they switched the
 * `CALENDAR`/`TELEGRAM` pair on. One occasion, two transports, each asked
 * the way the catalogue says (ADR-052); no second path beside it.
 *
 * The Telegram notice is keyed by the reminder's tag and its words, so a
 * sweep that retries a reminder after a failed push does not write twice,
 * while a moved appointment (new words) is announced again.
 */
export function remindVia(input: {
  prisma: PrismaClient;
  queues: QueueRegistry;
  push: boolean;
  telegram: boolean;
}) {
  const { prisma, queues } = input;
  return async (notification: ReminderNotification): Promise<void> => {
    if (input.telegram) {
      const digest = createHash('sha256')
        .update(`${notification.title}\n${notification.body}`)
        .digest('hex')
        .slice(0, 16);
      await queueTelegramNotices(
        { prisma, queues },
        {
          occasion: 'CALENDAR',
          userIds: [notification.userId],
          delivery: 'notice',
          key: () => `notice-${notification.tag}-${digest}`,
          text: async (userId) => {
            const t = channelTranslator(await localeOf(prisma, userId));
            return noticeHtml({
              title: notification.title,
              lines: [notification.body],
              open: t('telegram.notice.open', { url: notification.url }),
            });
          },
          correlationId: randomUUID(),
        },
      );
    }
    if (input.push) {
      await queues.enqueue(QUEUE_NAMES.push, {
        correlationId: randomUUID(),
        userId: notification.userId,
        kind: 'CALENDAR',
        notification: {
          title: notification.title,
          body: notification.body,
          url: notification.url,
          tag: notification.tag,
        },
      });
    }
  };
}
