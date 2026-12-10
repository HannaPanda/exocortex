import { describe, expect, it } from 'vitest';

import { buildReminderNotification, type ReminderContext } from './reminder-message';

const context: ReminderContext = {
  title: 'Zahnarzt',
  location: null,
  timeZone: 'Europe/Berlin',
  locale: 'de',
  now: new Date('2026-08-20T13:32:00.000Z'),
};

describe('buildReminderNotification', () => {
  it('names the remaining minutes and the local times', () => {
    const notification = buildReminderNotification(
      {
        start: new Date('2026-08-20T14:00:00.000Z'),
        end: new Date('2026-08-20T15:00:00.000Z'),
        allDay: false,
      },
      context,
    );

    // 14:00Z is 16:00 in Berlin, and the countdown is the real remainder.
    expect(notification).toEqual({ title: 'In 28 Minuten: Zahnarzt', body: '16:00 bis 17:00 Uhr' });
  });

  it('says "jetzt" once the appointment has started', () => {
    const notification = buildReminderNotification(
      { start: new Date('2026-08-20T13:30:00.000Z'), end: null, allDay: false },
      context,
    );

    expect(notification.title).toBe('Jetzt: Zahnarzt');
    // No end means a point in time, so only one clock reading is given.
    expect(notification.body).toBe('15:30 Uhr');
  });

  it('counts in hours when the lead time is long', () => {
    const notification = buildReminderNotification(
      { start: new Date('2026-08-20T16:02:00.000Z'), end: null, allDay: false },
      context,
    );

    expect(notification.title).toBe('In 2 Stunden 30 Minuten: Zahnarzt');
  });

  it('uses the singular for exactly one hour and one minute', () => {
    expect(
      buildReminderNotification(
        { start: new Date('2026-08-20T14:32:00.000Z'), end: null, allDay: false },
        context,
      ).title,
    ).toBe('In einer Stunde: Zahnarzt');
    expect(
      buildReminderNotification(
        { start: new Date('2026-08-20T13:33:00.000Z'), end: null, allDay: false },
        context,
      ).title,
    ).toBe('In einer Minute: Zahnarzt');
  });

  it('names the real last day of a multi-day all-day appointment', () => {
    const notification = buildReminderNotification(
      {
        // Exclusive end: the appointment covers the 20th to the 22nd.
        start: new Date('2026-08-20T00:00:00.000Z'),
        end: new Date('2026-08-23T00:00:00.000Z'),
        allDay: true,
      },
      { ...context, title: 'Urlaub' },
    );

    expect(notification).toEqual({
      title: 'Heute: Urlaub',
      body: 'Ganztägig, 20.08.2026 bis 22.08.2026',
    });
  });

  it('spells out an end that falls on another day', () => {
    const notification = buildReminderNotification(
      {
        start: new Date('2026-08-20T21:00:00.000Z'),
        end: new Date('2026-08-21T01:00:00.000Z'),
        allDay: false,
      },
      { ...context, title: 'Nachtschicht' },
    );

    // 23:00 Berlin to 03:00 the next day: a bare "bis 03:00" would be ambiguous.
    expect(notification.body).toBe('23:00 Uhr bis 21.08.2026, 03:00 Uhr');
  });

  it('puts the countdown and the title on the first line and the details on the second', () => {
    const notification = buildReminderNotification(
      {
        start: new Date('2026-08-20T14:00:00.000Z'),
        end: new Date('2026-08-20T15:00:00.000Z'),
        allDay: false,
      },
      { ...context, location: 'Praxis Dr. Meier' },
    );

    expect(notification).toEqual({
      title: 'In 28 Minuten: Zahnarzt',
      body: '16:00 bis 17:00 Uhr · Praxis Dr. Meier',
    });
  });

  it('never has an empty body, because a platform renders that differently', () => {
    const notification = buildReminderNotification(
      { start: new Date('2026-08-20T00:00:00.000Z'), end: null, allDay: true },
      { ...context, title: 'Geburtstag', location: null },
    );

    expect(notification).toEqual({ title: 'Heute: Geburtstag', body: 'Ganztägig' });
  });
});

describe('the reader’s language', () => {
  it('formats the times the way the owner’s language writes them (issue #98)', () => {
    const notification = buildReminderNotification(
      {
        start: new Date('2026-08-20T14:00:00.000Z'),
        end: new Date('2026-08-20T15:00:00.000Z'),
        allDay: false,
      },
      { ...context, locale: 'en' },
    );

    expect(notification.body).toContain('04:00 PM');
    expect(notification.body).not.toContain('16:00');
  });
});
