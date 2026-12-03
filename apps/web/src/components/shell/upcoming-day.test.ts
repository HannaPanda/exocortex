import { describe, expect, it } from 'vitest';

import { dayKey, upcomingDay } from './upcoming-day';

const BERLIN = 'Europe/Berlin';
const NEW_YORK = 'America/New_York';

describe('upcomingDay', () => {
  const now = new Date('2026-12-03T10:00:00Z');

  it('reads a timed entry in the reader’s zone', () => {
    // 23:30 UTC is already Friday in Berlin, still Thursday in New York.
    const startsAt = new Date('2026-12-03T23:30:00Z');
    expect(upcomingDay({ startsAt, endsAt: null, allDay: false }, now, BERLIN).kind).toBe(
      'tomorrow',
    );
    expect(upcomingDay({ startsAt, endsAt: null, allDay: false }, now, NEW_YORK).kind).toBe(
      'today',
    );
  });

  it('reads an all-day entry as a UTC calendar date in every zone', () => {
    const startsAt = new Date('2026-12-04T00:00:00Z');
    for (const zone of [BERLIN, NEW_YORK]) {
      expect(upcomingDay({ startsAt, endsAt: null, allDay: true }, now, zone).kind).toBe(
        'tomorrow',
      );
    }
  });

  it('names a later day as later', () => {
    const startsAt = new Date('2026-12-07T09:00:00Z');
    expect(upcomingDay({ startsAt, endsAt: null, allDay: false }, now, BERLIN).kind).toBe('later');
  });

  it('says until when a span that began before today runs, with an all-day end exclusive', () => {
    const day = upcomingDay(
      {
        startsAt: new Date('2026-12-01T00:00:00Z'),
        endsAt: new Date('2026-12-06T00:00:00Z'),
        allDay: true,
      },
      now,
      BERLIN,
    );
    expect(day.kind).toBe('running');
    if (day.kind === 'running') expect(dayKey(day.until, 'UTC')).toBe('2026-12-05');
  });
});
