import { describe, expect, it } from 'vitest';

import {
  type DatabaseBoardColumns,
  type DatabaseProperty,
  type DatabaseRow,
} from '@exocortex/contracts';

import { cardColumns, NO_VALUE_COLUMN } from './board-cards';
import { layOutColumns, optionBehind, withColumnSetting } from './board-layout';

const PROPERTIES = [
  { id: 'status', type: 'SELECT', options: [{ id: 'open' }, { id: 'done' }] },
  { id: 'due', type: 'DATE', options: [] },
  { id: 'size', type: 'SELECT', options: [{ id: 'small' }, { id: 'large' }] },
  { id: 'points', type: 'NUMBER', options: [] },
] as unknown as DatabaseProperty[];

function row(title: string, status: string | null, values: Record<string, unknown>): DatabaseRow {
  return {
    document: { id: title, title },
    values: Object.entries({ status, ...values }).map(([propertyId, value]) => ({
      propertyId,
      value,
    })),
  } as unknown as DatabaseRow;
}

const ROWS = [
  row('Aufgabe 10', 'open', { due: '2026-12-24', size: 'large', points: 10 }),
  row('Aufgabe 2', 'open', { due: null, size: 'small', points: 9 }),
  row('Aufgabe 3', 'open', { due: { start: '2026-12-01', end: null }, size: null, points: null }),
  row('Fertig', 'done', {}),
];

function layOut(settings: DatabaseBoardColumns, expanded: string[] = []) {
  const { shown, hidden } = layOutColumns(
    cardColumns(ROWS, PROPERTIES[0]!),
    settings,
    PROPERTIES,
    new Set(expanded),
  );
  const open = shown.find((column) => column.id === 'open');
  return {
    shown: shown.map((column) => column.id),
    hidden: hidden.map((column) => column.id),
    open: open?.rows.map((entry) => entry.document.title),
    total: open?.total,
    sorted: open?.sorted,
  };
}

const by = (propertyId: string, direction: 'asc' | 'desc' = 'asc'): DatabaseBoardColumns => ({
  open: { sort: { propertyId, direction } },
});

describe('layOutColumns', () => {
  it('keeps the order of the rows without settings', () => {
    expect(layOut({})).toMatchObject({
      shown: ['open', 'done', NO_VALUE_COLUMN],
      hidden: [],
      open: ['Aufgabe 10', 'Aufgabe 2', 'Aufgabe 3'],
      sorted: false,
    });
  });

  it('sorts dates and numbers with empty values last in both directions', () => {
    expect(layOut(by('due')).open).toEqual(['Aufgabe 3', 'Aufgabe 10', 'Aufgabe 2']);
    expect(layOut(by('due', 'desc')).open).toEqual(['Aufgabe 10', 'Aufgabe 3', 'Aufgabe 2']);
    expect(layOut(by('points')).open).toEqual(['Aufgabe 2', 'Aufgabe 10', 'Aufgabe 3']);
  });

  it('sorts a choice by the order of its options and a title by its numbers', () => {
    expect(layOut(by('size')).open).toEqual(['Aufgabe 2', 'Aufgabe 10', 'Aufgabe 3']);
    expect(layOut(by('title')).open).toEqual(['Aufgabe 2', 'Aufgabe 3', 'Aufgabe 10']);
  });

  it('ignores an order by a column that is gone', () => {
    expect(layOut(by('gone'))).toMatchObject({ sorted: false, open: layOut({}).open });
  });

  it('limits after sorting, keeps the total and shows everything when expanded', () => {
    const settings = { open: { ...by('due').open, limit: 1 } };
    expect(layOut(settings)).toMatchObject({ open: ['Aufgabe 3'], total: 3 });
    expect(layOut(settings, ['open']).open).toHaveLength(3);
  });

  it('steps back from the limit while it would hide a card just moved', () => {
    const open = (followed: string) =>
      layOutColumns(
        cardColumns(ROWS, PROPERTIES[0]!),
        { open: { limit: 2 } },
        PROPERTIES,
        new Set(),
        new Set([followed]),
      ).shown[0]?.rows.length;
    expect(open('Aufgabe 3')).toBe(3);
    expect(open('Aufgabe 2')).toBe(2);
  });

  it('takes hidden columns out, the one without a value too', () => {
    expect(layOut({ done: { hidden: true }, [NO_VALUE_COLUMN]: { hidden: true } })).toMatchObject({
      shown: ['open'],
      hidden: ['done', NO_VALUE_COLUMN],
    });
  });
});

describe('withColumnSetting', () => {
  it('changes one setting, clears an empty column and forgets unknown options', () => {
    const settings: DatabaseBoardColumns = { open: { limit: 5 }, gone: { hidden: true } };
    expect(withColumnSetting(settings, PROPERTIES, 'open', { hidden: true })).toEqual({
      open: { limit: 5, hidden: true },
    });
    expect(withColumnSetting(settings, PROPERTIES, 'open', { limit: undefined })).toEqual({});
  });
});

describe('optionBehind', () => {
  const OPTIONS = ['a', 'b', 'c', 'd'];

  it('moves past the neighbour that is shown', () => {
    const shown = ['a', 'c', 'd', NO_VALUE_COLUMN];
    expect(optionBehind(OPTIONS, shown, 'a', 'right')).toBe('c');
    expect(optionBehind(OPTIONS, shown, 'd', 'left')).toBe('b');
    expect(optionBehind(OPTIONS, shown, 'c', 'left')).toBeNull();
  });

  it('goes nowhere at either end', () => {
    expect(optionBehind(OPTIONS, OPTIONS, 'a', 'left')).toBeUndefined();
    expect(optionBehind(OPTIONS, [...OPTIONS, NO_VALUE_COLUMN], 'd', 'right')).toBeUndefined();
    expect(
      optionBehind(OPTIONS, [...OPTIONS, NO_VALUE_COLUMN], NO_VALUE_COLUMN, 'left'),
    ).toBeUndefined();
  });
});
