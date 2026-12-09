import { documentRowResponseSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale, validTimeZone } from '@exocortex/i18n';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { REMINDER_WINDOW_MS } from './reminder-constants';
import { buildReminderNotification } from './reminder-message';
import { isDue, reminderWindowFor } from './reminder-time';
import { type SendRemindersResult } from './reminders';
import { readSpan, valueOf } from './rows';

export interface SendDateRemindersInput {
  prisma: PrismaClient;
  /** An API client acting as the given user; a row is read as the person reminded. */
  apiClientFor: (userId: string) => ExocortexApiClient;
  /** Enqueues one push for one person, as the occasion `CALENDAR`. */
  pushTo: (input: {
    userId: string;
    title: string;
    body: string;
    url: string;
    tag: string;
  }) => Promise<void>;
  /** The workspace's calendar zone, used when the person chose none. */
  timeZoneFor: (workspaceId: string) => Promise<string>;
  appUrl: string;
  logger: Logger;
  now: Date;
}

/**
 * Sends every push a date column owes somebody, once (issue #372).
 *
 * The same sweep as the calendar's appointments and on the same minute tick
 * (`calendar-remind`): no delayed job per row, so a date that moves needs
 * nobody to find and cancel anything. A reminder row names a person and a
 * column; a cell in that column whose moment has come is announced to that
 * person, and `remindedFor` on the delivery row is the cell's start at the
 * time, so the same date is never announced twice and a moved one is.
 *
 * The row is read through the API as that person before anything is sent: a
 * withdrawn grant or a row moved out of reach silences its reminder, and the
 * title and date announced are the ones the person would see.
 */
export async function sendDueDateReminders(
  input: SendDateRemindersInput,
): Promise<SendRemindersResult> {
  const result: SendRemindersResult = { sent: 0, pending: 0, failed: 0 };

  const reminders = await input.prisma.databaseDateReminder.findMany({
    where: { property: { type: 'DATE', document: { archivedAt: null } } },
    include: {
      user: { select: { locale: true, timeZone: true } },
      property: { select: { name: true, document: { select: { workspaceId: true } } } },
    },
  });

  for (const reminder of reminders) {
    // Wide on purpose, like the calendar's: the exact decision is made per
    // cell from its own span, this only has to avoid missing a candidate. An
    // all-day date is announced at a local hour that can fall on the day
    // before its stored date in a zone far enough ahead of UTC.
    const cells = await input.prisma.documentPropertyValue.findMany({
      where: {
        propertyId: reminder.propertyId,
        dateValue: {
          gte: new Date(input.now.getTime() - REMINDER_WINDOW_MS),
          lte: new Date(input.now.getTime() + reminder.leadMinutes * 60_000 + REMINDER_WINDOW_MS),
        },
        document: { archivedAt: null },
      },
      select: {
        documentId: true,
        dateValue: true,
        dateAllDay: true,
        document: {
          select: {
            dateReminderDeliveries: {
              where: { reminderId: reminder.id },
              select: { remindedFor: true },
            },
          },
        },
      },
    });

    const workspaceId = reminder.property.document.workspaceId;
    const timeZone =
      validTimeZone(reminder.user.timeZone) ?? (await input.timeZoneFor(workspaceId));
    const schedule = {
      leadMinutes: reminder.leadMinutes,
      allDayHour: reminder.allDayHour,
      timeZone,
    };

    for (const cell of cells) {
      if (cell.dateValue === null) continue;
      const announced = cell.document.dateReminderDeliveries[0]?.remindedFor;
      if (announced?.getTime() === cell.dateValue.getTime()) continue;
      const window = reminderWindowFor(
        { start: cell.dateValue, allDay: cell.dateAllDay === true },
        schedule,
      );
      if (!isDue(window, input.now)) {
        result.pending += 1;
        continue;
      }

      const outcome = await announce(input, {
        reminderId: reminder.id,
        userId: reminder.userId,
        rowId: cell.documentId,
        propertyId: reminder.propertyId,
        columnName: reminder.property.name,
        workspaceId,
        timeZone,
        locale: resolveLocale({ preference: reminder.user.locale }),
      });
      if (outcome === 'sent') result.sent += 1;
      if (outcome === 'failed') result.failed += 1;
    }
  }

  return result;
}

/**
 * Reads one row as the person and pushes its reminder. `skipped` is a row the
 * person can no longer read, or whose cell is empty now: not an error and not
 * marked, so a row that comes back still gets its reminder.
 */
async function announce(
  input: SendDateRemindersInput,
  target: {
    reminderId: string;
    userId: string;
    rowId: string;
    propertyId: string;
    columnName: string;
    workspaceId: string;
    timeZone: string;
    locale: ReturnType<typeof resolveLocale>;
  },
): Promise<'sent' | 'failed' | 'skipped'> {
  let read;
  try {
    read = await input.apiClientFor(target.userId).request({
      method: 'GET',
      path: `/api/documents/${target.rowId}/row`,
      responseSchema: documentRowResponseSchema,
    });
  } catch (error) {
    input.logger.debug('Date reminder row not readable as its person', {
      rowId: target.rowId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return 'skipped';
  }
  const row = read.row;
  if (row === null) return 'skipped';
  const cell = readSpan(valueOf(row, target.propertyId));
  if (cell === null) return 'skipped';

  const start = new Date(cell.start);
  const span = { start, end: cell.end === null ? null : new Date(cell.end), allDay: cell.allDay };
  const url = `${input.appUrl.replace(/\/$/, '')}/arbeitsbereich/${target.workspaceId}/seite/${target.rowId}`;
  const notification = buildReminderNotification(span, {
    title: row.document.title,
    // The column's name where an appointment names its place: a row can
    // carry several dates, and "Abgabe" is what tells them apart.
    location: target.columnName,
    url,
    timeZone: target.timeZone,
    locale: target.locale,
    now: input.now,
  });

  try {
    await input.pushTo({
      userId: target.userId,
      title: notification.title,
      body: notification.body,
      url,
      // Per row and column, so a reminder re-sent after the date moved
      // replaces the earlier one instead of stacking beside it.
      tag: `date-reminder:${target.rowId}:${target.propertyId}`,
    });
  } catch (error) {
    input.logger.warn('Could not enqueue a date reminder', {
      reminderId: target.reminderId,
      rowId: target.rowId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return 'failed';
  }

  await input.prisma.databaseDateReminderDelivery.upsert({
    where: { reminderId_rowId: { reminderId: target.reminderId, rowId: target.rowId } },
    create: { reminderId: target.reminderId, rowId: target.rowId, remindedFor: start },
    update: { remindedFor: start },
  });
  return 'sent';
}
