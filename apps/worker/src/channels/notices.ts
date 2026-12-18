import { type NotificationKind, QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient, telegramNoticeRecipients } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { escapeTelegramHtml } from './telegram-html';

/**
 * Telegram as a notification channel (issue #211, ADR-135).
 *
 * An occasion from the catalogue of ADR-052 reaches a linked chat the way a
 * run's answer does (ADR-134): as a `channel_delivery` row with an
 * idempotency key, queued on `channel-delivery`, whose chat is read from the
 * person's link when it is sent. Who is asked first is
 * `telegramNoticeRecipients`: a live link, an unlocked account, and the
 * occasion's `TELEGRAM` pair switched on; nobody else gets a row.
 *
 * What a notice says is short on purpose: a title and a link into the
 * browser, never a page's text. `notice_run` and `notice_attention` name
 * their subject only and are written when they are sent, from the subject as
 * it stands then; `notice` and `notice_admin` carry their sentence, because
 * a reminder and an alert are built from facts the sender already checked.
 */

export type ChannelNoticeKind = 'notice_run' | 'notice_attention' | 'notice' | 'notice_admin';

export interface ChannelNoticeInput {
  occasion: NotificationKind;
  userIds: readonly string[];
  delivery: ChannelNoticeKind;
  /** The idempotency key for one person; the same key twice is one message. */
  key: (userId: string) => string;
  runId?: string;
  subjectId?: string;
  /** The sentence, for `notice` and `notice_admin`, in the person's language. */
  text?: (userId: string) => Promise<string> | string;
  correlationId: string;
}

/** Queues one notice per person who wants it; answers how many were queued. Never throws. */
export async function queueTelegramNotices(
  dependencies: { prisma: PrismaClient; queues: QueueRegistry },
  input: ChannelNoticeInput,
): Promise<number> {
  const { prisma, queues } = dependencies;
  const recipients = await telegramNoticeRecipients(prisma, input.userIds, input.occasion);
  let queued = 0;
  for (const userId of recipients) {
    const text = input.text === undefined ? null : await input.text(userId);
    const created = await prisma.channelDelivery.createManyAndReturn({
      data: [
        {
          channel: 'TELEGRAM',
          idempotencyKey: input.key(userId),
          userId,
          kind: input.delivery,
          runId: input.runId ?? null,
          subjectId: input.subjectId ?? null,
          text,
        },
      ],
      skipDuplicates: true,
      select: { id: true },
    });
    const row = created[0];
    if (row === undefined) continue;
    await queues.enqueue(QUEUE_NAMES.channelDelivery, {
      correlationId: input.correlationId,
      deliveryId: row.id,
    });
    queued += 1;
  }
  return queued;
}

/** A notice's lines as Telegram HTML: a bold title, plain lines, and where to go. */
export function noticeHtml(input: {
  title: string;
  lines?: readonly (string | null | undefined)[];
  /** Already a sentence with the address in it, e.g. "Im Browser: https://...". */
  open?: string | null;
}): string {
  const parts = [`<b>${escapeTelegramHtml(input.title.trim())}</b>`];
  for (const line of input.lines ?? []) {
    if (line === null || line === undefined || line.trim().length === 0) continue;
    parts.push(escapeTelegramHtml(line.trim()));
  }
  if (input.open !== null && input.open !== undefined) parts.push(escapeTelegramHtml(input.open));
  return parts.join('\n');
}
