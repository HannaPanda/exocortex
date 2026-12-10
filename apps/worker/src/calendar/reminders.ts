import { type CalendarLinkPropertyMap, parseCalendarLinkPropertyMap } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale, validTimeZone } from '@exocortex/i18n';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { type ReminderNotifier } from './notifier';
import { REMINDER_WINDOW_MS } from './reminder-constants';
import {
  buildReminderMessage,
  buildReminderNotification,
  type ReminderContext,
  type ReminderSpan,
} from './reminder-message';
import { isDue, type ReminderSchedule, reminderWindowFor } from './reminder-time';
import { readAllRows, readSpan, readText, valueOf } from './rows';

export interface SendRemindersInput {
  prisma: PrismaClient;
  /** An API client acting as the given user; the sweep reads rows as their owner. */
  apiClientFor: (userId: string) => ExocortexApiClient;
  /**
   * The deployment-wide channel: one messenger, one target, everybody's
   * appointments. Null when none is configured, which is now an ordinary
   * state rather than the end of the sweep -- push is the other channel and
   * either of them alone is enough (issue #30, ADR-048).
   */
  notifier: ReminderNotifier | null;
  /**
   * Notifies the calendar's *owner* on their own devices.
   *
   * The per-person half of the same reminder, and the reason it takes a user
   * id: the command notifier reaches one configured target, which on a
   * deployment with two accounts is the wrong person half the time.
   */
  pushTo:
    | ((input: {
        userId: string;
        title: string;
        body: string;
        url: string;
        tag: string;
      }) => Promise<void>)
    | null;
  logger: Logger;
  /**
   * The schedule in force for one workspace (issue #52, ADR-023).
   *
   * A resolver rather than a value: lead time, all-day hour and time zone are
   * workspace-scoped keys now, and this sweep spans every account on the
   * deployment. Two people in two time zones would otherwise be reminded on
   * whichever one the administrator happened to type in.
   *
   * `personal` says the calendar is one its owner connected themselves (issue
   * #379), which the workspace's switch does not silence.
   */
  scheduleFor: (workspaceId: string, personal: boolean) => Promise<ReminderSchedule | null>;
  /** Public base URL, so a reminder can link back to the page. */
  appUrl: string;
  now: Date;
}

export interface SendRemindersResult {
  sent: number;
  /** Appointments in the window whose moment has not come, or has passed. */
  pending: number;
  /** Reminders that could not be delivered; they stay due and are retried. */
  failed: number;
}

/**
 * Sends every reminder that is due, once.
 *
 * Deliberately a sweep and not a delayed job per appointment. A delayed job has to
 * be found and cancelled whenever an appointment moves, and a mirrored series
 * moves *by itself* as the clock passes each occurrence -- so the queue would fill
 * with jobs for times that no longer exist, and the one job that mattered would be
 * the one that got lost in a restart. A sweep holds no state that can rot: it asks
 * "what is due now" and the answer is derived from the mirror every time.
 *
 * Idempotence comes from comparing `remindedFor` against `occurrenceStart` rather
 * than from a flag. Equal means announced; an appointment that moves gets a fresh
 * reminder because its start no longer matches, which is exactly right -- a new
 * time is news.
 */
export async function sendDueReminders(input: SendRemindersInput): Promise<SendRemindersResult> {
  const result: SendRemindersResult = { sent: 0, pending: 0, failed: 0 };

  const candidates = await input.prisma.calendarObjectState.findMany({
    where: {
      deletedAt: null,
      rowDocumentId: { not: null },
      occurrenceStart: {
        gte: new Date(input.now.getTime() - REMINDER_WINDOW_MS),
        lte: new Date(input.now.getTime() + REMINDER_WINDOW_MS),
      },
      // A VTODO's due date is a deadline, not an appointment. Announcing it as
      // "in 30 minutes" would be a different feature wearing this one's clothes.
      link: { enabled: true, component: 'VEVENT', account: { enabled: true } },
    },
    include: {
      link: {
        include: {
          account: {
            select: {
              userId: true,
              workspaceId: true,
              credentialRef: true,
              user: { select: { locale: true, timeZone: true } },
            },
          },
        },
      },
    },
  });

  const fresh = candidates.filter(
    (state) =>
      state.occurrenceStart !== null &&
      state.remindedFor?.getTime() !== state.occurrenceStart.getTime(),
  );
  if (fresh.length === 0) return result;

  // The rows are read once per link, not once per appointment: the span, the title
  // and the location all come from the row, because the row is what a human last
  // edited and therefore what they expect to be reminded of.
  const rowsByLink = new Map<string, Awaited<ReturnType<typeof readAllRows>>>();
  for (const state of fresh) {
    if (rowsByLink.has(state.linkId)) continue;
    try {
      const client = input.apiClientFor(state.link.account.userId);
      rowsByLink.set(state.linkId, await readAllRows(client, state.link.documentId));
    } catch (error) {
      input.logger.warn('Could not read a mirror database for reminders', {
        linkId: state.linkId,
        reason: error instanceof Error ? error.message : String(error),
      });
      rowsByLink.set(state.linkId, []);
    }
  }

  for (const state of fresh) {
    const occurrenceStart = state.occurrenceStart;
    if (occurrenceStart === null || state.rowDocumentId === null) continue;

    const row = rowsByLink
      .get(state.linkId)
      ?.find((entry) => entry.document.id === state.rowDocumentId);
    // No row means archived, deleted, or not readable. Not an error and not
    // marked as reminded: if it comes back, it deserves its reminder.
    if (row === undefined) continue;

    const map: CalendarLinkPropertyMap = parseCalendarLinkPropertyMap(
      state.link.propertyMap as Record<string, unknown> | null,
    );
    const cell = readSpan(valueOf(row, map.date));
    if (cell === null) continue;

    const span = {
      start: new Date(cell.start),
      end: cell.end === null ? null : new Date(cell.end),
      allDay: cell.allDay,
    };
    // Null means this workspace has reminders switched off. Skipped silently
    // and not counted as pending: nothing is waiting to happen here.
    const personal = state.link.account.credentialRef === null;
    // Only push may carry a personal appointment; without it there is nothing
    // to send and nothing to retry every minute.
    if (personal && input.pushTo === null) continue;
    const schedule = await input.scheduleFor(state.link.account.workspaceId, personal);
    if (schedule === null) continue;
    if (!isDue(reminderWindowFor(span, schedule), input.now)) {
      result.pending += 1;
      continue;
    }

    const url = `${input.appUrl.replace(/\/$/, '')}/arbeitsbereich/${state.link.account.workspaceId}/seite/${state.rowDocumentId}`;
    const context = {
      title: row.document.title,
      location: readText(valueOf(row, map.location)),
      url,
      // When the reminder is due stays the workspace's calendar zone; the
      // times it names are in the owner's own zone when they chose one
      // (issue #328, ADR-062).
      timeZone: validTimeZone(state.link.account.user.timeZone) ?? schedule.timeZone,
      // The owner's language, on both channels: the deployment-wide one names
      // no account of its own, and the appointment is the owner's (issue #98).
      locale: resolveLocale({ preference: state.link.account.user.locale }),
      now: input.now,
    };

    const failures = await deliver(input, {
      span,
      context,
      personal,
      userId: state.link.account.userId,
      url,
      rowDocumentId: state.rowDocumentId,
    });
    if (failures !== null) {
      // Left unmarked on purpose, so the next sweep tries again while the
      // appointment is still ahead. A reminder that failed silently is worse than
      // no reminder at all, so it is also logged.
      input.logger.warn('Could not deliver a calendar reminder', {
        stateId: state.id,
        reason: failures.join('; '),
      });
      result.failed += 1;
      continue;
    }

    await input.prisma.calendarObjectState.update({
      where: { id: state.id },
      data: { remindedFor: occurrenceStart },
    });
    result.sent += 1;
  }

  return result;
}

/**
 * Sends one reminder on every configured channel.
 *
 * Returns null when at least one channel accepted it, and the collected
 * reasons when none did. One of them succeeding is enough to call the
 * appointment announced: the alternative -- marking only when both worked --
 * would re-announce on the channel that already delivered, every minute, until
 * the broken one came back. That is precisely the failure a reminder must not
 * have.
 */
async function deliver(
  input: SendRemindersInput,
  event: {
    span: ReminderSpan;
    context: ReminderContext;
    /**
     * A calendar its owner connected (issue #379). The command notifier
     * reaches the one target the operator configured, which is somebody
     * else; such an appointment goes to its owner's devices and nowhere else.
     */
    personal: boolean;
    userId: string;
    url: string;
    rowDocumentId: string;
  },
): Promise<string[] | null> {
  let delivered = false;
  const failures: string[] = [];

  if (input.notifier !== null && !event.personal) {
    try {
      await input.notifier.send(buildReminderMessage(event.span, event.context));
      delivered = true;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (input.pushTo !== null) {
    const notification = buildReminderNotification(event.span, event.context);
    try {
      await input.pushTo({
        userId: event.userId,
        title: notification.title,
        body: notification.body,
        url: event.url,
        // Per appointment, so a reminder re-sent after an edit replaces the
        // earlier one instead of stacking beside it.
        tag: `calendar:${event.rowDocumentId}`,
      });
      delivered = true;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  // Push took it, so the sweep marks the appointment and the failure above
  // would never be heard of: say so once per notifier and process instead of
  // failing silently on every reminder (issue #385).
  if (delivered && failures.length > 0 && input.notifier !== null) {
    warnCommandFailureOnce(input.notifier, input.logger, failures[0] ?? '');
  }

  return delivered ? null : failures;
}

const warnedNotifiers = new WeakSet<ReminderNotifier>();

/** Logs the first failure of the command notifier; later ones stay quiet. */
function warnCommandFailureOnce(notifier: ReminderNotifier, logger: Logger, reason: string): void {
  if (warnedNotifiers.has(notifier)) return;
  warnedNotifiers.add(notifier);
  logger.warn(
    'The calendar reminder command failed; reminders reach push devices only. Not repeated until the worker restarts',
    { reason },
  );
}
