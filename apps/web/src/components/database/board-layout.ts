import {
  BOARD_SORTABLE_PROPERTY_TYPES,
  DATABASE_TITLE_COLUMN_KEY,
  type DatabaseBoardColumn,
  type DatabaseBoardColumns,
  type DatabaseProperty,
  type DatabaseRow,
} from '@exocortex/contracts';

import { type CardColumn, NO_VALUE_COLUMN } from './board-cards';

/**
 * What a board shows of its columns (issue #453): which ones, in what order
 * their cards stand and how many of them. Pure functions; the settings are
 * `config.boardColumns` of the view.
 */

export interface ShownColumn extends CardColumn {
  /** Every card of the column, those behind the limit included. */
  total: number;
  /** Whether the column has an order of its own. */
  sorted: boolean;
}

/** The numbers of cards the column menu offers. */
export const COLUMN_LIMITS = [5, 10, 20, 50] as const;

export function boardSortColumns(properties: readonly DatabaseProperty[]): DatabaseProperty[] {
  return properties.filter((property) =>
    (BOARD_SORTABLE_PROPERTY_TYPES as readonly string[]).includes(property.type),
  );
}

type SortKey = string | number | null;

/** What a card is ordered by; `null` stands last in both directions, as in a sorted view. */
function sortKeyOf(row: DatabaseRow, propertyId: string, property?: DatabaseProperty): SortKey {
  if (propertyId === DATABASE_TITLE_COLUMN_KEY) return row.document.title;
  const value = row.values.find((entry) => entry.propertyId === propertyId)?.value ?? null;
  if (value === null || value === '' || Array.isArray(value)) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object') return value.start;
  if (property?.type !== 'SELECT') return value;
  const place = property.options.findIndex((option) => option.id === value);
  return place === -1 ? null : place;
}

const TEXT_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareKeys(left: string | number, right: string | number): number {
  return typeof left === 'number' && typeof right === 'number'
    ? left - right
    : TEXT_ORDER.compare(String(left), String(right));
}

function sortCards(
  rows: readonly DatabaseRow[],
  sort: NonNullable<DatabaseBoardColumn['sort']>,
  property: DatabaseProperty | undefined,
): DatabaseRow[] {
  const sign = sort.direction === 'desc' ? -1 : 1;
  return rows
    .map((row) => ({ row, key: sortKeyOf(row, sort.propertyId, property) }))
    .sort((left, right) => {
      if (left.key === null || right.key === null) {
        return Number(left.key === null) - Number(right.key === null);
      }
      return sign * compareKeys(left.key, right.key);
    })
    .map(({ row }) => row);
}

/**
 * The columns as the board draws them, and the ones it leaves out. A limit
 * steps back while it would hide a `followed` card: one just moved or made,
 * which must not vanish from under the person's hand.
 */
export function layOutColumns(
  columns: readonly CardColumn[],
  settings: DatabaseBoardColumns,
  properties: readonly DatabaseProperty[],
  expanded: ReadonlySet<string>,
  followed: ReadonlySet<string> = new Set(),
): { shown: ShownColumn[]; hidden: ShownColumn[] } {
  const laidOut = columns.map((column): ShownColumn => {
    const { sort, limit } = settings[column.id] ?? {};
    const property = properties.find((entry) => entry.id === sort?.propertyId);
    // An order by a column that is gone is no order.
    const sorted =
      sort !== undefined &&
      (sort.propertyId === DATABASE_TITLE_COLUMN_KEY || property !== undefined);
    const rows = sorted ? sortCards(column.rows, sort, property) : column.rows;
    const whole =
      limit === undefined ||
      expanded.has(column.id) ||
      rows.slice(limit).some((row) => followed.has(row.document.id));
    return {
      id: column.id,
      rows: whole ? rows : rows.slice(0, limit),
      total: rows.length,
      sorted,
    };
  });
  const isHidden = (column: ShownColumn): boolean => settings[column.id]?.hidden === true;
  return {
    shown: laidOut.filter((column) => !isHidden(column)),
    hidden: laidOut.filter(isHidden),
  };
}

/**
 * The settings with one column's changed. `undefined` takes a setting away,
 * and settings of options that no longer exist are left behind, because the
 * server refuses a key it does not know.
 */
export function withColumnSetting(
  settings: DatabaseBoardColumns,
  properties: readonly DatabaseProperty[],
  columnId: string,
  change: { [Key in keyof DatabaseBoardColumn]: DatabaseBoardColumn[Key] | undefined },
): DatabaseBoardColumns {
  const known = new Set([
    NO_VALUE_COLUMN,
    ...properties
      .filter((property) => property.type === 'SELECT')
      .flatMap((property) => property.options.map((option) => option.id)),
  ]);
  const next: DatabaseBoardColumns = {};
  for (const [key, column] of Object.entries({
    ...settings,
    [columnId]: { ...settings[columnId], ...change },
  })) {
    const set = Object.entries(column).filter(
      ([name, value]) => value !== undefined && !(name === 'hidden' && value === false),
    );
    if (known.has(key) && set.length > 0) next[key] = Object.fromEntries(set);
  }
  return next;
}

/**
 * The option a column goes behind to stand one place further, past the next
 * column the board shows: `null` for the first place, `undefined` when there
 * is nowhere to go. Cards without a value always stand last.
 */
export function optionBehind(
  optionIds: readonly string[],
  shownIds: readonly string[],
  columnId: string,
  side: 'left' | 'right',
): string | null | undefined {
  const shown = shownIds.filter((id) => id !== NO_VALUE_COLUMN);
  const at = shown.indexOf(columnId);
  const neighbour = at === -1 ? undefined : shown[at + (side === 'left' ? -1 : 1)];
  if (neighbour === undefined) return undefined;
  if (side === 'right') return neighbour;
  return optionIds.filter((id) => id !== columnId)[optionIds.indexOf(neighbour) - 1] ?? null;
}
