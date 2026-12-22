import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * How a board view shows each of its columns (issue #453). It is a setting of
 * the view, so two boards over one database can disagree; the order of the
 * columns is not here, because it is the order of the column's options.
 */

/** The key of the column holding the cards without a value. No option id looks like this. */
export const DATABASE_NO_VALUE_COLUMN_KEY = '__no_value__';

export const MAX_BOARD_COLUMN_CARDS = 500;

export const databaseBoardColumnSchema = z.object({
  /** Left out of the board; its cards stay what they are. */
  hidden: z.boolean().optional(),
  /** The most cards shown at first; the rest is one press away. */
  limit: z.number().int().min(1).max(MAX_BOARD_COLUMN_CARDS).optional(),
  /** This column's own order, instead of the view's. A column id, or "title". */
  sort: z
    .object({
      propertyId: z.union([idSchema, z.literal('title')]),
      direction: z.enum(['asc', 'desc']),
    })
    .optional(),
});
export type DatabaseBoardColumn = z.infer<typeof databaseBoardColumnSchema>;

/** Keyed by option id or `DATABASE_NO_VALUE_COLUMN_KEY`; a missing key means the defaults. */
export const databaseBoardColumnsSchema = z.record(
  z.string().min(1).max(64),
  databaseBoardColumnSchema,
);
export type DatabaseBoardColumns = z.infer<typeof databaseBoardColumnsSchema>;

/**
 * Column types whose values have an order the board can apply to the rows it
 * holds. The others are lists or ids, which sort by nothing a reader sees.
 */
export const BOARD_SORTABLE_PROPERTY_TYPES = [
  'TEXT',
  'NUMBER',
  'SELECT',
  'DATE',
  'CHECKBOX',
  'URL',
  'EMAIL',
  'PHONE',
  'CREATED_TIME',
  'UPDATED_TIME',
  'ROLLUP',
  'FORMULA',
  'UNIQUE_ID',
] as const;

/**
 * A stored view config without what a deleted column or option left in its
 * board settings, or null when nothing did. As with the calendar colour, only
 * that key changes and a blob that does not parse is left alone.
 */
export function configWithoutBoardLeftovers(
  config: unknown,
  gone: { propertyId?: string; optionIds: readonly string[] },
): Record<string, unknown> | null {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
  const stored = config as Record<string, unknown>;
  const columns = databaseBoardColumnsSchema.safeParse(stored['boardColumns']);
  if (!columns.success) return null;
  let changed = false;
  const kept: DatabaseBoardColumns = {};
  for (const [key, column] of Object.entries(columns.data)) {
    if (gone.optionIds.includes(key)) {
      changed = true;
      continue;
    }
    const { sort, ...rest } = column;
    const sortGone = sort !== undefined && sort.propertyId === gone.propertyId;
    if (sortGone) changed = true;
    kept[key] = sortGone ? rest : column;
  }
  return changed ? { ...stored, boardColumns: kept } : null;
}
