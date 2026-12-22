import {
  DATABASE_NO_VALUE_COLUMN_KEY,
  type DatabaseProperty,
  type DatabaseRow,
} from '@exocortex/contracts';

/**
 * Where the cards of a board are and where one of them may go (issue #433).
 * Pure functions, so the rules can be tested without a pointer.
 */

/** The column of the cards without a value. No option id looks like this. */
export const NO_VALUE_COLUMN = DATABASE_NO_VALUE_COLUMN_KEY;

export interface CardColumn {
  /** The option's id, or `NO_VALUE_COLUMN`. */
  id: string;
  rows: DatabaseRow[];
}

/** A place on the board: before the card that has `index` others above it. */
export interface CardSlot {
  columnId: string;
  /** Counted without the card being moved. */
  index: number;
}

/**
 * One card's way to its new place, as the two routes take it: a new value of
 * the grouping column, a new neighbour in the database's own order, or both.
 */
export interface CardMove {
  rowId: string;
  /**
   * The grouping column the move was made in. It travels with the move,
   * because the board may be showing another one before the move is sent.
   */
  propertyId: string;
  /** The new column, or `null` when the card stays in its own. */
  columnId: string | null;
  /** The new neighbour, or `null` when the order stays as it is. */
  place: { side: 'after' | 'before'; rowId: string } | null;
}

export function cardColumnOf(row: DatabaseRow, propertyId: string): string {
  const value = row.values.find((entry) => entry.propertyId === propertyId)?.value;
  return typeof value === 'string' ? value : NO_VALUE_COLUMN;
}

/** The columns as the board shows them: the options in order, "no value" last. */
export function cardColumns(
  rows: readonly DatabaseRow[],
  groupProperty: Pick<DatabaseProperty, 'id' | 'options'>,
): CardColumn[] {
  return [...groupProperty.options.map((option) => option.id), NO_VALUE_COLUMN].map((id) => ({
    id,
    rows: rows.filter((row) => cardColumnOf(row, groupProperty.id) === id),
  }));
}

/** The rows as they will be once the server has made this move. */
export function applyCardMove(rows: readonly DatabaseRow[], move: CardMove): DatabaseRow[] {
  const card = rows.find((row) => row.document.id === move.rowId);
  if (card === undefined) return [...rows];
  const { propertyId, columnId, place } = move;
  const moved =
    columnId === null
      ? card
      : {
          ...card,
          values: [
            ...card.values.filter((entry) => entry.propertyId !== propertyId),
            { propertyId, value: columnId === NO_VALUE_COLUMN ? null : columnId },
          ],
        };
  if (place === null) return rows.map((row) => (row === card ? moved : row));
  const others = rows.filter((row) => row !== card);
  const at = others.findIndex((row) => row.document.id === place.rowId);
  // The neighbour left the board meanwhile; the server decides where it goes.
  if (at === -1) return rows.map((row) => (row === card ? moved : row));
  others.splice(place.side === 'after' ? at + 1 : at, 0, moved);
  return others;
}

/** Where a card is now, or `null` when the board does not show it. */
export function slotOfCard(columns: readonly CardColumn[], rowId: string): CardSlot | null {
  for (const column of columns) {
    const index = column.rows.findIndex((row) => row.document.id === rowId);
    if (index !== -1) return { columnId: column.id, index };
  }
  return null;
}

/** The cards of a column without the one being moved. */
function othersIn(columns: readonly CardColumn[], columnId: string, rowId: string): string[] {
  const column = columns.find((entry) => entry.id === columnId);
  return (column?.rows ?? []).map((row) => row.document.id).filter((id) => id !== rowId);
}

/** How many places a column offers the card being moved. */
export function placesIn(columns: readonly CardColumn[], columnId: string, rowId: string): number {
  return othersIn(columns, columnId, rowId).length + 1;
}

/**
 * The move that takes a card to `slot`, or `null` when it is there already.
 *
 * In a sorted view the order is the sort's, so only the column can change. The
 * same holds when the new value alone puts the card in the right place: the
 * order is then left as it is rather than written to the same effect.
 */
export function moveToSlot(
  rows: readonly DatabaseRow[],
  groupProperty: Pick<DatabaseProperty, 'id' | 'options'>,
  rowId: string,
  slot: CardSlot,
  sorted: boolean,
): CardMove | null {
  const columns = cardColumns(rows, groupProperty);
  const from = slotOfCard(columns, rowId);
  if (from === null || !columns.some((column) => column.id === slot.columnId)) return null;
  const valueOnly: CardMove = {
    rowId,
    propertyId: groupProperty.id,
    columnId: from.columnId === slot.columnId ? null : slot.columnId,
    place: null,
  };
  const landed = slotOfCard(cardColumns(applyCardMove(rows, valueOnly), groupProperty), rowId);
  const others = othersIn(columns, slot.columnId, rowId);
  const index = Math.min(slot.index, others.length);
  if (sorted || landed?.index === index) return valueOnly.columnId === null ? null : valueOnly;
  const above = others[index - 1];
  const below = others[index];
  if (above !== undefined) return { ...valueOnly, place: { side: 'after', rowId: above } };
  if (below !== undefined) return { ...valueOnly, place: { side: 'before', rowId: below } };
  return valueOnly.columnId === null ? null : valueOnly;
}

export type CardStep = 'up' | 'down' | 'left' | 'right';

/** One arrow key's worth of moving; the edges of the board stop it. */
export function stepSlot(
  columns: readonly CardColumn[],
  rowId: string,
  slot: CardSlot,
  step: CardStep,
): CardSlot {
  if (step === 'up' || step === 'down') {
    const last = placesIn(columns, slot.columnId, rowId) - 1;
    const index = slot.index + (step === 'up' ? -1 : 1);
    return { ...slot, index: Math.max(0, Math.min(index, last)) };
  }
  const at = columns.findIndex((column) => column.id === slot.columnId);
  const next = columns[at + (step === 'left' ? -1 : 1)];
  if (at === -1 || next === undefined) return slot;
  return {
    columnId: next.id,
    index: Math.min(slot.index, placesIn(columns, next.id, rowId) - 1),
  };
}

/** A column on the screen; `middles` are its cards' centres, without the carried one. */
export interface ColumnBox {
  id: string;
  left: number;
  right: number;
  middles: number[];
}

/** The place under the pointer: the nearest column, between the cards it has passed. */
export function slotAt(boxes: readonly ColumnBox[], x: number, y: number): CardSlot | null {
  const distance = (box: ColumnBox): number => Math.max(box.left - x, x - box.right, 0);
  let nearest: ColumnBox | null = null;
  for (const box of boxes) {
    if (nearest === null || distance(box) < distance(nearest)) nearest = box;
  }
  if (nearest === null) return null;
  return { columnId: nearest.id, index: nearest.middles.filter((middle) => y > middle).length };
}

/** How close to an edge a carried card starts scrolling, in pixels. */
const EDGE = 48;
/** The fastest scroll per frame, reached at the edge itself. */
const MAX_SPEED = 14;

/** Pixels to scroll this frame for a pointer at `at` between `start` and `end`. */
export function edgeSpeed(at: number, start: number, end: number): number {
  // Two zones that would overlap in a short area share it instead.
  const zone = Math.min(EDGE, (end - start) / 3);
  if (zone <= 0) return 0;
  const towardsStart = Math.min(1, (start + zone - at) / zone);
  const towardsEnd = Math.min(1, (at - (end - zone)) / zone);
  if (towardsStart > 0) return -Math.ceil(towardsStart * MAX_SPEED);
  if (towardsEnd > 0) return Math.ceil(towardsEnd * MAX_SPEED);
  return 0;
}
