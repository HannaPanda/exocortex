import { randomUUID } from 'node:crypto';

import {
  type NotificationKind,
  type OpsNoticeMessage,
  type PushDeliveryJob,
  type PushNotificationKind,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type OpsNoticeFacts, opsNoticeWords, resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { noticeHtml, queueTelegramNotices } from '../../channels/notices';

import { type MaintenanceContext } from './context';

/**
 * One operational notice for the deployment's admins (issue #385, ADR-111).
 * Facts only: the words are rendered per reader from `message`.
 */
export interface AdminNotice extends OpsNoticeFacts {
  /** The push occasion; each is switchable per device (ADR-052). */
  kind: PushNotificationKind;
  message: OpsNoticeMessage;
  /** Replaces an earlier notice with the same tag on the lock screen. */
  tag: string;
  /** Where a tap leads, below the application's base URL. */
  path: string;
}

/** Words for one notice in one locale (null: the deployment's own language). */
export function adminNoticeWords(
  notice: OpsNoticeFacts,
  locale: string | null,
): { title: string; body: string } {
  const resolved = resolveLocale({ preference: locale });
  return opsNoticeWords(serverTranslator(resolved, 'push'), notice, resolved);
}

/**
 * Queues one Telegram notice of `occasion` for every admin who linked a chat
 * and switched that pair on (issue #211, ADR-135). `key` names the notice
 * once per admin, so a sweep that runs twice writes once. Answers how many
 * were queued. The sentence is rendered per admin, in their language.
 */
export async function queueAdminTelegram(
  context: Pick<MaintenanceContext, 'prisma' | 'queues' | 'payload'>,
  input: {
    occasion: NotificationKind;
    key: (userId: string) => string;
    words: (locale: string | null) => { title: string; lines: readonly (string | null)[] };
    url: string | null;
  },
): Promise<number> {
  const { prisma, queues } = context;
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN', disabledAt: null },
    select: { id: true, locale: true },
  });
  if (admins.length === 0) return 0;
  const locales = new Map(admins.map((admin) => [admin.id, admin.locale]));
  return queueTelegramNotices(
    { prisma, queues },
    {
      occasion: input.occasion,
      userIds: admins.map((admin) => admin.id),
      delivery: 'notice_admin',
      key: input.key,
      text: (userId) => {
        const locale = locales.get(userId) ?? null;
        const words = input.words(locale);
        const t = serverTranslator(resolveLocale({ preference: locale }), 'channels');
        return noticeHtml({
          title: words.title,
          lines: words.lines,
          open: input.url === null ? null : t('telegram.notice.open', { url: input.url }),
        });
      },
      correlationId: context.payload.correlationId,
    },
  );
}

/**
 * Tells the admins (issue #384 for the PDF engine, generalised in #385): every
 * notice is kept as an `ops_notice` row and pushed to each admin device that
 * lists its kind, and goes to each admin's linked Telegram chat where they
 * switched its `TELEGRAM` pair on (issue #211, ADR-135; off by default). The
 * Telegram line through Hermes that was dropped in #385 stays dropped: this
 * one is the deployment's own sender, asked through the catalogue. Never
 * throws: a notice that cannot be delivered is logged, because the sweep that
 * found it has other work.
 */
export async function notifyAdmins(
  context: MaintenanceContext,
  notices: readonly AdminNotice[],
): Promise<void> {
  if (notices.length === 0) return;
  const { prisma, queues, payload, logger } = context;
  const base = context.appUrl.replace(/\/$/, '');
  for (const notice of notices) {
    logger.warn('Operational notice for the admins', {
      message: notice.message,
      model: notice.model,
      count: notice.count,
    });
  }
  let ids: string[] = [];
  try {
    const rows = await prisma.opsNotice.createManyAndReturn({
      data: notices.map((notice) => ({
        kind: notice.kind,
        message: notice.message,
        model: notice.model,
        count: notice.count,
        costMicroUsd: notice.costMicroUsd,
      })),
      select: { id: true },
    });
    ids = rows.map((row) => row.id);
  } catch (error) {
    logger.warn('Could not keep the operational notices', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    const kinds = [...new Set(notices.map((notice) => notice.kind))];
    const admins = await prisma.user.findMany({
      where: {
        role: 'ADMIN',
        disabledAt: null,
        pushSubscriptions: { some: { kinds: { hasSome: kinds } } },
      },
      select: { id: true, locale: true },
    });
    for (const admin of admins) {
      for (const notice of notices) {
        const words = adminNoticeWords(notice, admin.locale);
        const job: Omit<PushDeliveryJob, 'correlationId'> = {
          userId: admin.id,
          kind: notice.kind,
          notification: {
            title: words.title,
            body: words.body,
            url: base.length === 0 ? null : `${base}${notice.path}`,
            tag: notice.tag,
          },
        };
        await queues.enqueue(QUEUE_NAMES.push, { correlationId: payload.correlationId, ...job });
      }
    }
  } catch (error) {
    logger.warn('Could not queue the push for the admins', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  for (const [index, notice] of notices.entries()) {
    // Keyed by the kept row, so the same notice is one message; a notice
    // that could not be kept gets a key of its own and is still told.
    const noticeId = ids[index] ?? randomUUID();
    try {
      await queueAdminTelegram(context, {
        occasion: notice.kind,
        key: (userId) => `notice-ops-${noticeId}-${userId}`,
        words: (locale) => {
          const words = adminNoticeWords(notice, locale);
          return { title: words.title, lines: [words.body] };
        },
        url: base.length === 0 ? null : `${base}${notice.path}`,
      });
    } catch (error) {
      logger.warn('Could not queue the Telegram notice for the admins', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
