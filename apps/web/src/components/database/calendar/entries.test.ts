import { describe, expect, it } from 'vitest';

import { type DatabaseProperty, type DatabaseRow } from '@exocortex/contracts';

import { coveredDayKeys, dayKeyOf, groupEntriesByDay, toCalendarEntries } from './entries';

function row(title: string, value: unknown, color?: unknown): DatabaseRow {
  return {
    document: { id: title, title },
    values: [
      { propertyId: 'when', value },
      ...(color === undefined ? [] : [{ propertyId: 'kind', value: color }]),
    ],
  } as unknown as DatabaseRow;
}

const timed = { id: 'when', config: { includeTime: true } };
const wholeDays = { id: 'when', config: { includeTime: false } };

function selectProperty(type: 'SELECT' | 'MULTI_SELECT'): DatabaseProperty {
  return {
    id: 'kind',
    type,
    options: [
      { id: 'work', label: 'Arbeit', color: 'blue', orderKey: 'a' },
      { id: 'break', label: 'Pause', color: 'green', orderKey: 'b' },
    ],
  } as unknown as DatabaseProperty;
}

describe('coveredDayKeys', () => {
  it('returns one day for a value with no end', () => {
    expect(coveredDayKeys('2026-09-18T09:00:00.000Z', null, false)).toEqual(['2026-09-18']);
  });

  it('does not bleed into the next day when a span ends at midnight', () => {
    expect(coveredDayKeys('2026-09-18T00:00:00.000Z', '2026-09-19T00:00:00.000Z', true)).toEqual([
      '2026-09-18',
    ]);
  });

  it('covers every day of a multi-day span', () => {
    expect(coveredDayKeys('2026-09-18T00:00:00.000Z', '2026-09-21T00:00:00.000Z', true)).toEqual([
      '2026-09-18',
      '2026-09-19',
      '2026-09-20',
    ]);
  });

  it('reads an all-day value off the string rather than converting it', () => {
    // 00:00 UTC is the previous evening west of Greenwich; a birthday still
    // belongs on the date it was written on.
    expect(coveredDayKeys('2026-09-18T00:00:00.000Z', null, true)).toEqual(['2026-09-18']);
  });
});

describe('toCalendarEntries', () => {
  it('reads both DATE response shapes and skips what it cannot plot', () => {
    const entries = toCalendarEntries(
      [
        row('Spanne', { start: '2026-09-18T09:00:00.000Z', end: null, allDay: false }),
        row('Zeitpunkt', '2026-09-18T11:00:00.000Z'),
        row('Leer', null),
      ],
      timed,
    );

    expect(entries.map((entry) => entry.row.document.title)).toEqual(['Spanne', 'Zeitpunkt']);
  });

  it('reads a column without a time as whole days, on the day that was written', () => {
    // A due date is stored as UTC midnight. Read as an instant it lands at
    // 01:00 in Berlin and on the previous evening west of Greenwich, so the
    // column's own setting decides, whatever shape the value arrives in.
    const entries = toCalendarEntries(
      [
        row('Fällig', '2026-09-18T00:00:00.000Z'),
        row('Spanne', { start: '2026-09-19T00:00:00.000Z', end: null, allDay: false }),
      ],
      wholeDays,
    );

    expect(entries.map((entry) => entry.allDay)).toEqual([true, true]);
    expect(entries.map((entry) => dayKeyOf(entry.start, entry.allDay))).toEqual([
      '2026-09-18',
      '2026-09-19',
    ]);
    expect(
      groupEntriesByDay(entries, 'de')
        .get('2026-09-18')
        ?.map((entry) => entry.row.document.title),
    ).toEqual(['Fällig']);
  });

  it('keeps a value of a column with a time as an instant', () => {
    const [entry] = toCalendarEntries([row('Termin', '2026-09-18T09:00:00.000Z')], timed);
    expect(entry?.allDay).toBe(false);
  });

  it('treats a column created before the setting existed as one without a time', () => {
    const [entry] = toCalendarEntries([row('Alt', '2026-09-18T00:00:00.000Z')], {
      id: 'when',
      config: null,
    });
    expect(entry?.allDay).toBe(true);
  });
});

describe('entry colours', () => {
  it('takes the colour of the one chosen option', () => {
    const entries = toCalendarEntries(
      [
        row('Arbeit', '2026-09-18T09:00:00.000Z', 'work'),
        row('Pause', '2026-09-18T12:00:00.000Z', 'break'),
      ],
      timed,
      selectProperty('SELECT'),
    );
    expect(entries.map((entry) => entry.color)).toEqual(['blue', 'green']);
  });

  it('stays neutral for an empty cell, a gone option, several options and no colour column', () => {
    const rows = [
      row('Leer', '2026-09-18T09:00:00.000Z', null),
      row('Weg', '2026-09-18T10:00:00.000Z', 'gone'),
      row('Beides', '2026-09-18T11:00:00.000Z', ['work', 'break']),
      row('Eins', '2026-09-18T12:00:00.000Z', ['break']),
    ];
    expect(
      toCalendarEntries(rows, timed, selectProperty('MULTI_SELECT')).map((entry) => entry.color),
    ).toEqual([null, null, null, 'green']);
    expect(toCalendarEntries(rows, timed).map((entry) => entry.color)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('ignores a colour column that is no longer a choice', () => {
    const text = { ...selectProperty('SELECT'), type: 'TEXT' } as DatabaseProperty;
    const [entry] = toCalendarEntries(
      [row('Arbeit', '2026-09-18T09:00:00.000Z', 'work')],
      timed,
      text,
    );
    expect(entry?.color).toBeNull();
  });
});

describe('groupEntriesByDay', () => {
  it('puts all-day entries first and the rest in time order', () => {
    const grouped = groupEntriesByDay(
      toCalendarEntries(
        [
          // Timed values are placed in the viewer's day, so they are written
          // here as local times: the assertion then holds in any zone.
          row('Mittag', new Date(2026, 8, 18, 12).toISOString()),
          row('Geburtstag', { start: '2026-09-18T00:00:00.000Z', end: null, allDay: true }),
          row('Morgen', new Date(2026, 8, 18, 8).toISOString()),
        ],
        timed,
      ),
      'de',
    );

    expect(grouped.get('2026-09-18')?.map((entry) => entry.row.document.title)).toEqual([
      'Geburtstag',
      'Morgen',
      'Mittag',
    ]);
  });
});
