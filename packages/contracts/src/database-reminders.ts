import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * A push reminder on a DATE column of a database (issue #372).
 *
 * A reminder belongs to one person and one column. Whoever switches it on is
 * whoever is reminded: a person subscribes themselves to the dates in a
 * column, and nobody can make a phone in somebody else's pocket buzz. A row
 * whose date in that column comes due sends one push to that person's
 * devices, as the occasion `CALENDAR`, so the switch a device already has for
 * appointments decides here too (ADR-048, ADR-052).
 *
 * When it goes out follows the cell, the same two rules the calendar's
 * reminders use: a date with a time of day is announced `leadMinutes` before
 * it, an all-day date at `allDayHour` local time on its day. The time zone is
 * the person's own, or the workspace's calendar zone when they chose none.
 * The minute sweep that already announces calendar appointments does the
 * work; there is no second clock.
 */

/** A day. Further ahead than that is a deadline, not a reminder. */
export const DATE_REMINDER_MAX_LEAD_MINUTES = 24 * 60;

/** What a new reminder starts with: on time, and at eight on an all-day date. */
export const DATE_REMINDER_DEFAULTS = { leadMinutes: 0, allDayHour: 8 } as const;

export const databaseDateReminderSchema = z.object({
  /** The DATE column this reminder watches. */
  propertyId: idSchema,
  /** The database the column belongs to. */
  documentId: idSchema,
  leadMinutes: z.number().int().min(0).max(DATE_REMINDER_MAX_LEAD_MINUTES),
  allDayHour: z.number().int().min(0).max(23),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type DatabaseDateReminder = z.infer<typeof databaseDateReminderSchema>;

export const setDatabaseDateReminderRequestSchema = z.object({
  leadMinutes: z
    .number()
    .int()
    .min(0)
    .max(DATE_REMINDER_MAX_LEAD_MINUTES)
    .default(DATE_REMINDER_DEFAULTS.leadMinutes),
  allDayHour: z.number().int().min(0).max(23).default(DATE_REMINDER_DEFAULTS.allDayHour),
});
export type SetDatabaseDateReminderRequest = z.input<typeof setDatabaseDateReminderRequestSchema>;

/** The caller's own reminders on one database: never anybody else's. */
export const databaseDateRemindersResponseSchema = z.object({
  reminders: z.array(databaseDateReminderSchema),
});
export type DatabaseDateRemindersResponse = z.infer<typeof databaseDateRemindersResponseSchema>;
