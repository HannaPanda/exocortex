/**
 * Which day an entry of "Demnächst fällig" falls on, relative to the reader
 * (issue #353).
 *
 * Kept pure and apart from the component so the one rule that is easy to get
 * wrong is tested: an all-day date is a calendar date stored at UTC midnight
 * and is read in UTC, while a timed one is an instant and is read in the
 * reader's zone. Reading an all-day Friday in Berlin's zone would still say
 * Friday, but reading it in New York's would say Thursday.
 */

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` of an instant in a zone. */
export function dayKey(instant: Date, timeZone: string): string {
  // en-CA writes a date as YYYY-MM-DD, which is the one ordering that
  // compares as text.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

function shiftDay(key: string, days: number): string {
  const time = Date.parse(`${key}T00:00:00Z`) + days * DAY_IN_MS;
  return new Date(time).toISOString().slice(0, 10);
}

export type UpcomingDay =
  /** Started before today and still running: say until when. */
  { kind: 'running'; until: Date } | { kind: 'today' } | { kind: 'tomorrow' } | { kind: 'later' };

export interface UpcomingSpan {
  startsAt: Date;
  endsAt: Date | null;
  allDay: boolean;
}

export function upcomingDay(span: UpcomingSpan, now: Date, timeZone: string): UpcomingDay {
  const zone = span.allDay ? 'UTC' : timeZone;
  const today = dayKey(now, timeZone);
  const start = dayKey(span.startsAt, zone);
  if (start < today) {
    // An all-day end is exclusive: a span ending at Saturday's midnight runs
    // until Friday, and that is the day to name.
    const until =
      span.endsAt === null
        ? span.startsAt
        : span.allDay
          ? new Date(span.endsAt.getTime() - DAY_IN_MS)
          : span.endsAt;
    return { kind: 'running', until };
  }
  if (start === today) return { kind: 'today' };
  if (start === shiftDay(today, 1)) return { kind: 'tomorrow' };
  return { kind: 'later' };
}
