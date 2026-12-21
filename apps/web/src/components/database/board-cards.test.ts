import { describe, expect, it } from 'vitest';

import { type DatabaseProperty, type DatabaseRow } from '@exocortex/contracts';

import {
  applyCardMove,
  cardColumns,
  edgeSpeed,
  moveToSlot,
  NO_VALUE_COLUMN,
  slotAt,
  stepSlot,
} from './board-cards';

const GROUP = {
  id: 'status',
  options: [{ id: 'open' }, { id: 'done' }],
} as unknown as DatabaseProperty;

function row(id: string, value: string | null): DatabaseRow {
  return {
    document: { id },
    values: [{ propertyId: 'status', value }],
  } as unknown as DatabaseRow;
}

/** open: a, b, c -- done: d -- no value: e; the database's order is a d b e c. */
const ROWS = [
  row('a', 'open'),
  row('d', 'done'),
  row('b', 'open'),
  row('e', null),
  row('c', 'open'),
];

function layout(rows: readonly DatabaseRow[]): Record<string, string[]> {
  return Object.fromEntries(
    cardColumns(rows, GROUP).map((column) => [
      column.id,
      column.rows.map((entry) => entry.document.id),
    ]),
  );
}

function after(rowId: string, columnId: string, index: number, sorted = false) {
  const move = moveToSlot(ROWS, GROUP, rowId, { columnId, index }, sorted);
  return { move, layout: layout(move === null ? ROWS : applyCardMove(ROWS, move)) };
}

describe('moving a card to a slot', () => {
  it('reorders within a column without touching the value', () => {
    const { move, layout: result } = after('c', 'open', 0);
    expect(move).toEqual({
      rowId: 'c',
      propertyId: 'status',
      columnId: null,
      place: { side: 'before', rowId: 'a' },
    });
    expect(result.open).toEqual(['c', 'a', 'b']);
  });

  it('lands between two cards of another column', () => {
    const { move, layout: result } = after('d', 'open', 2);
    expect(move).toEqual({
      rowId: 'd',
      propertyId: 'status',
      columnId: 'open',
      place: { side: 'after', rowId: 'b' },
    });
    expect(result).toEqual({ open: ['a', 'b', 'd', 'c'], done: [], [NO_VALUE_COLUMN]: ['e'] });
  });

  it('writes no order when the value alone puts the card there', () => {
    // d already stands between a and b in the database's order.
    expect(after('d', 'open', 1).move).toEqual({
      rowId: 'd',
      propertyId: 'status',
      columnId: 'open',
      place: null,
    });
  });

  it('clears the value on the column without one', () => {
    const { layout: result, move } = after('a', NO_VALUE_COLUMN, 1);
    expect(result[NO_VALUE_COLUMN]).toEqual(['e', 'a']);
    const moved = applyCardMove(ROWS, move!).find((entry) => entry.document.id === 'a');
    expect(moved?.values).toEqual([{ propertyId: 'status', value: null }]);
  });

  it('does nothing for the place the card already has', () => {
    expect(after('b', 'open', 1).move).toBeNull();
  });

  it('changes only the column in a sorted view', () => {
    expect(after('c', 'open', 0, true).move).toBeNull();
    expect(after('d', 'open', 3, true).move).toEqual({
      rowId: 'd',
      propertyId: 'status',
      columnId: 'open',
      place: null,
    });
  });

  it('gives the same rows when a move is applied to an answer that has it already', () => {
    const { move } = after('d', 'open', 2);
    const once = applyCardMove(ROWS, move!);
    expect(layout(applyCardMove(once, move!))).toEqual(layout(once));
  });

  it('changes the column the move was made in, whatever the board groups by now', () => {
    const { move } = after('a', NO_VALUE_COLUMN, 1);
    const other = { propertyId: 'priority', value: 'high' };
    const rows = ROWS.map((entry) => ({ ...entry, values: [...entry.values, other] }));
    const moved = applyCardMove(rows, move!).find((entry) => entry.document.id === 'a');
    expect(moved?.values).toContainEqual(other);
    expect(moved?.values).toContainEqual({ propertyId: 'status', value: null });
  });

  it('keeps the rows when the card or its neighbour is gone', () => {
    const place = { side: 'after' as const, rowId: 'gone' };
    expect(
      applyCardMove(ROWS, { rowId: 'x', propertyId: 'status', columnId: 'done', place }),
    ).toEqual(ROWS);
    expect(
      layout(applyCardMove(ROWS, { rowId: 'a', propertyId: 'status', columnId: null, place })),
    ).toEqual(layout(ROWS));
  });
});

describe('stepping with the arrow keys', () => {
  const columns = cardColumns(ROWS, GROUP);

  it('stops at both ends of a column and of the board', () => {
    expect(stepSlot(columns, 'a', { columnId: 'open', index: 0 }, 'up').index).toBe(0);
    expect(stepSlot(columns, 'a', { columnId: 'open', index: 2 }, 'down').index).toBe(2);
    const first = { columnId: 'open', index: 0 };
    expect(stepSlot(columns, 'a', first, 'left')).toBe(first);
    const last = { columnId: NO_VALUE_COLUMN, index: 0 };
    expect(stepSlot(columns, 'a', last, 'right')).toBe(last);
  });

  it('keeps the height in the next column as far as that one reaches', () => {
    expect(stepSlot(columns, 'c', { columnId: 'open', index: 2 }, 'right')).toEqual({
      columnId: 'done',
      index: 1,
    });
  });
});

describe('the place under the pointer', () => {
  const boxes = [
    { id: 'open', left: 0, right: 100, middles: [20, 60] },
    { id: 'done', left: 110, right: 210, middles: [] },
  ];

  it('counts the cards the pointer has passed', () => {
    expect(slotAt(boxes, 50, 10)).toEqual({ columnId: 'open', index: 0 });
    expect(slotAt(boxes, 50, 40)).toEqual({ columnId: 'open', index: 1 });
    expect(slotAt(boxes, 50, 400)).toEqual({ columnId: 'open', index: 2 });
  });

  it('takes the nearest column beside and between them', () => {
    expect(slotAt(boxes, 108, 10)?.columnId).toBe('done');
    expect(slotAt(boxes, 900, 10)?.columnId).toBe('done');
    expect(slotAt([], 0, 0)).toBeNull();
  });

  it('scrolls only near an edge, faster the closer', () => {
    expect(edgeSpeed(500, 0, 1000)).toBe(0);
    expect(edgeSpeed(0, 0, 1000)).toBeLessThan(edgeSpeed(40, 0, 1000));
    expect(edgeSpeed(1000, 0, 1000)).toBeGreaterThan(0);
    expect(edgeSpeed(1500, 0, 1000)).toBe(edgeSpeed(1000, 0, 1000));
  });
});
