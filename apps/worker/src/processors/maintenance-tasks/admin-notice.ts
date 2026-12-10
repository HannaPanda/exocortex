import {
  type OpsNoticeMessage,
  type PushDeliveryJob,
  type PushNotificationKind,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type OpsNoticeFacts, opsNoticeWords, resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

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
 * Tells the admins (issue #384 for the PDF engine, generalised in #385): every
 * notice is kept as an `ops_notice` row, pushed to each admin device that
 * lists its kind, and all of them go to Telegram in one message through the
 * calendar reminder's Hermes sender. Never throws: a notice that cannot be
 * delivered is logged, because the sweep that found it has other work.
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
  try {
    await prisma.opsNotice.createMany({
      data: notices.map((notice) => ({
        kind: notice.kind,
        message: notice.message,
        model: notice.model,
        count: notice.count,
        costMicroUsd: notice.costMicroUsd,
      })),
    });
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
  if (context.adminNotifier === null) return;
  try {
    // The deployment's own language: the Telegram chat is the admins', not a person's.
    const lines = notices.map((notice) => {
      const words = adminNoticeWords(notice, null);
      return `${words.title}. ${words.body}`;
    });
    await context.adminNotifier.send(`eXocortex: ${lines.join('\n')}`);
  } catch (error) {
    logger.warn('Could not send the Telegram message for the admins', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
