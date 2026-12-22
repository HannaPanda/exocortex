import { z } from 'zod';

import { foreignTextSchema } from './ai-trust';
import { databasePropertyAiSchema } from './database-ai-fill';
import { databaseBoardColumnsSchema } from './database-board';
import { databaseNameOrIdSchema } from './database-value-resolution';
import { documentSummarySchema } from './documents';
import { documentTitleSchema, idSchema, isoDateTimeSchema, paginationSchema } from './primitives';

/**
 * Notion-style databases. A database is a `Document` with `type: 'COLLECTION'`;
 * its rows are ordinary `Document` children (`type: 'PAGE'`), so a row is a
 * fully editable page with its own tree position, search index, trash and
 * authorization (see ADR-011). This file only models the typed schema layered
 * on top: properties, views, filters/sorts and row property values.
 */

export const databasePropertyTypeSchema = z.enum([
  'TEXT',
  'NUMBER',
  'SELECT',
  'MULTI_SELECT',
  'DATE',
  'CHECKBOX',
  'URL',
  'EMAIL',
  'PHONE',
  'PERSON',
  'FILES',
  'CREATED_TIME',
  'UPDATED_TIME',
  'CREATED_BY',
  'UPDATED_BY',
  'RELATION',
  'ROLLUP',
  'FORMULA',
  'UNIQUE_ID',
]);
export type DatabasePropertyType = z.infer<typeof databasePropertyTypeSchema>;

/** Property types the query engine and property-write endpoint implement. */
export const IMPLEMENTED_PROPERTY_TYPES = [
  'TEXT',
  'NUMBER',
  'SELECT',
  'MULTI_SELECT',
  'DATE',
  'CHECKBOX',
  'URL',
  'EMAIL',
  'PHONE',
  'PERSON',
  'FILES',
  'CREATED_TIME',
  'UPDATED_TIME',
  'CREATED_BY',
  'UPDATED_BY',
  'RELATION',
  'ROLLUP',
  'FORMULA',
  'UNIQUE_ID',
] as const satisfies readonly DatabasePropertyType[];

/** Property types computed from the row `Document` itself, never stored. */
export const COMPUTED_PROPERTY_TYPES = [
  'CREATED_TIME',
  'UPDATED_TIME',
  'CREATED_BY',
  'UPDATED_BY',
] as const satisfies readonly DatabasePropertyType[];

/**
 * Property types the query engine computes from *other* rows on every read:
 * a rollup aggregates over a relation, a formula evaluates an expression. They
 * are never written, so a write to one is a client mistake rather than an
 * update (ADR-041).
 */
export const DERIVED_PROPERTY_TYPES = [
  'ROLLUP',
  'FORMULA',
] as const satisfies readonly DatabasePropertyType[];

/**
 * Property types that need a `config` before they mean anything. Creating one
 * without it is refused rather than stored half-finished, because a rollup
 * with no relation and a formula with no expression are not columns yet.
 */
export const CONFIGURED_PROPERTY_TYPES = [
  'RELATION',
  'ROLLUP',
  'FORMULA',
] as const satisfies readonly DatabasePropertyType[];

/** Property types whose value is a JSON array of ids. */
export const ARRAY_VALUED_PROPERTY_TYPES = [
  'MULTI_SELECT',
  'PERSON',
  'FILES',
  'RELATION',
] as const satisfies readonly DatabasePropertyType[];

/**
 * Same nine names as the `--content-*`/`--content-bg-*` tokens in
 * packages/ui/src/tokens.css. Duplicated here rather than imported because
 * `packages/contracts` must stay dependency-free (dependency-graph.mjs);
 * apps/web maps both to the same Tailwind classes.
 */
export const DATABASE_OPTION_COLORS = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
] as const;
export const databaseOptionColorSchema = z.enum(DATABASE_OPTION_COLORS);
export type DatabaseOptionColor = z.infer<typeof databaseOptionColorSchema>;

export const databasePropertyOptionSchema = z.object({
  id: idSchema,
  label: z.string().trim().min(1).max(100),
  color: databaseOptionColorSchema,
  orderKey: z.string(),
});
export type DatabasePropertyOption = z.infer<typeof databasePropertyOptionSchema>;

export const createDatabasePropertyOptionRequestSchema = z.object({
  label: z.string().trim().min(1).max(100),
  color: databaseOptionColorSchema,
});
export type CreateDatabasePropertyOptionRequest = z.infer<
  typeof createDatabasePropertyOptionRequestSchema
>;

/** How many options a column may be created with in one request (issue #340). */
export const MAX_INITIAL_PROPERTY_OPTIONS = 100;

export const updateDatabasePropertyOptionRequestSchema = z.object({
  label: z.string().trim().min(1).max(100).optional(),
  color: databaseOptionColorSchema.optional(),
  /** The option this one goes behind, or null for the first place (issue #453). */
  afterOptionId: idSchema.nullable().optional(),
});
export type UpdateDatabasePropertyOptionRequest = z.infer<
  typeof updateDatabasePropertyOptionRequestSchema
>;

// ---------------------------------------------------------------------------
// DATE property configuration
// ---------------------------------------------------------------------------

/**
 * Typed shape of a DATE property's `config` bag.
 *
 * `isRange` is what separates a due date from a calendar event, and it decides
 * the *response* shape of every value of that property: `false` keeps the bare
 * ISO string every existing client already reads, `true` returns
 * `databaseDateRangeValueSchema`. Flipping it is therefore a contract change
 * for that one property, never a global one -- which is why the flag lives on
 * the property and not on the value.
 */
export const databaseDatePropertyConfigSchema = z.object({
  /** Whether values carry a time-of-day. Parsing and display hint. */
  includeTime: z.boolean().default(false),
  /** Whether a value is a span with an end. A calendar event is, a due date is not. */
  isRange: z.boolean().default(false),
  /**
   * IANA zone the wall-clock parts are meant in, e.g. `Europe/Berlin`. Null
   * means "render in the viewer's zone". Stored values are always UTC instants;
   * this only says which zone they were authored in, which a recurring event
   * and an external calendar both need to round-trip correctly.
   */
  timeZone: z.string().trim().min(1).max(64).nullable().default(null),
});
export type DatabaseDatePropertyConfig = z.infer<typeof databaseDatePropertyConfigSchema>;

/**
 * Reads a DATE property's config, filling in defaults for a property created
 * before the field existed. Never throws: an unparsable bag falls back to the
 * defaults, because a hand-edited row must not be able to break a query.
 */
export function parseDatePropertyConfig(
  config: Record<string, unknown> | null | undefined,
): DatabaseDatePropertyConfig {
  const parsed = databaseDatePropertyConfigSchema.safeParse(config ?? {});
  return parsed.success ? parsed.data : databaseDatePropertyConfigSchema.parse({});
}

// ---------------------------------------------------------------------------
// UNIQUE_ID property configuration (issue #339)
// ---------------------------------------------------------------------------

/**
 * A UNIQUE_ID column's prefix: letters, digits, `_` and `.`, no dash, because
 * the dash is what joins it to the number ("DA-123") and what a search for an
 * id is split at.
 */
export const databaseUniqueIdPrefixSchema = z
  .string()
  .trim()
  .max(20)
  .regex(/^[\p{Letter}\p{Number}_.]*$/u);

/**
 * What a UNIQUE_ID column's `config` holds: the prefix, nothing else. The
 * counter is `nextNumber` on the property, because it moves with every row
 * and a config is what a person sets.
 *
 * On a create or an update the request may also carry `startAt`, the number
 * the next row is to get. It is an instruction, never stored: the counter
 * takes it, but never below the highest number already given plus one, so a
 * number can never be handed out twice.
 */
export const databaseUniqueIdPropertyConfigSchema = z.object({
  prefix: databaseUniqueIdPrefixSchema.nullable().default(null),
});
export type DatabaseUniqueIdPropertyConfig = z.infer<typeof databaseUniqueIdPropertyConfigSchema>;

/** What a request may send: an absent prefix keeps the stored one. */
export const databaseUniqueIdConfigRequestSchema = z
  .object({
    prefix: databaseUniqueIdPrefixSchema.nullable().optional(),
    startAt: z.number().int().min(0).max(2_000_000_000).optional(),
  })
  .strict();

/** Reads a UNIQUE_ID column's config; never throws. */
export function parseUniqueIdPropertyConfig(
  config: Record<string, unknown> | null | undefined,
): DatabaseUniqueIdPropertyConfig {
  const parsed = databaseUniqueIdPropertyConfigSchema.safeParse(config ?? {});
  const prefix = parsed.success ? parsed.data.prefix : null;
  return { prefix: prefix === null || prefix === '' ? null : prefix };
}

/** How a number of a UNIQUE_ID column reads: "DA-123", or "123" without a prefix. */
export function formatUniqueId(prefix: string | null, value: number): string {
  return prefix === null || prefix === '' ? String(value) : `${prefix}-${value}`;
}

/**
 * The number a written UNIQUE_ID value names: a number, or the id as it
 * reads ("DA-123"), whose prefix has to be the column's. Null when it names
 * none, which the caller refuses.
 */
export function parseUniqueIdValue(prefix: string | null, value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 2_000_000_000 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const id = parseUniqueIdQuery(value);
  if (id === null) return null;
  if (id.prefix !== '' && id.prefix !== (prefix ?? '').toLowerCase()) return null;
  return parseUniqueIdValue(prefix, id.value);
}

/**
 * What a search for an id asks for: "DA-123", "da 123" or "DA123" name the
 * prefix "da" and the number 123, a bare "123" names a column without prefix.
 * Null for anything else, which is then no id search at all.
 */
export function parseUniqueIdQuery(query: string): { prefix: string; value: number } | null {
  // The prefix is everything before the trailing digits, less one dash or
  // space joining them; a lazy prefix inside an optional group would take the
  // first digit for itself.
  const match = /^\s*(.*?)(\d{1,10})\s*$/u.exec(query);
  if (match === null) return null;
  const prefix = (match[1] ?? '').replace(/[-\s]$/u, '');
  if (!/^[\p{Letter}\p{Number}_.]*$/u.test(prefix)) return null;
  return { prefix: prefix.toLowerCase(), value: Number(match[2]) };
}

/**
 * What a column is for (issue #341): shown as the tooltip of its header and
 * edited in its menu. Plain text, trimmed; an empty one is stored as none.
 */
export const DATABASE_PROPERTY_DESCRIPTION_MAX = 1000;
export const databasePropertyDescriptionSchema = z
  .string()
  .trim()
  .max(DATABASE_PROPERTY_DESCRIPTION_MAX);

export const databasePropertySchema = z.object({
  id: idSchema,
  documentId: idSchema,
  type: databasePropertyTypeSchema,
  name: z.string().trim().min(1).max(100),
  orderKey: z.string(),
  config: z.record(z.string(), z.unknown()).nullable(),
  /**
   * What the column is for (issue #341), null when nobody wrote it. Absent
   * where a property is answered by something older than the field.
   */
  description: z.string().nullable().optional(),
  options: z.array(databasePropertyOptionSchema),
  /**
   * The column's AI instruction (issue #237, ADR-099), null when it has none.
   * Absent where a property is answered by something older than the field.
   */
  ai: databasePropertyAiSchema.nullable().optional(),
  /**
   * UNIQUE_ID only (issue #339): the number the next row will get. Absent
   * for every other type.
   */
  nextNumber: z.number().int().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type DatabaseProperty = z.infer<typeof databasePropertySchema>;

export const createDatabasePropertyRequestSchema = z.object({
  type: databasePropertyTypeSchema,
  name: z.string().trim().min(1).max(100),
  /** Server derives the fractional orderKey; omit for "append to the end". */
  afterPropertyId: idSchema.nullable().optional(),
  /**
   * Type-specific configuration, validated against the schema for `type`.
   * Required for RELATION, ROLLUP and FORMULA (`CONFIGURED_PROPERTY_TYPES`):
   * those three carry their whole meaning in it.
   */
  config: z.record(z.string(), z.unknown()).nullable().optional(),
  /** What the column is for (issue #341). Empty or null leaves it without one. */
  description: databasePropertyDescriptionSchema.nullable().optional(),
  /**
   * SELECT and MULTI_SELECT only: the options the column starts with, in
   * order, created in the same transaction as the column (issue #340). Any
   * other type refuses a non-empty list rather than dropping it.
   */
  options: z
    .array(createDatabasePropertyOptionRequestSchema)
    .max(MAX_INITIAL_PROPERTY_OPTIONS)
    .optional(),
});
export type CreateDatabasePropertyRequest = z.infer<typeof createDatabasePropertyRequestSchema>;

export const updateDatabasePropertyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    config: z.record(z.string(), z.unknown()).nullable().optional(),
    /** Empty or null removes the description (issue #341). */
    description: databasePropertyDescriptionSchema.nullable().optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined || value.config !== undefined || value.description !== undefined,
    { message: 'At least one of "name", "config" or "description" must be provided' },
  );
export type UpdateDatabasePropertyRequest = z.infer<typeof updateDatabasePropertyRequestSchema>;

export const reorderDatabasePropertyRequestSchema = z.object({
  afterPropertyId: idSchema.nullable(),
  beforePropertyId: idSchema.nullable().optional(),
});
export type ReorderDatabasePropertyRequest = z.infer<typeof reorderDatabasePropertyRequestSchema>;

// ---------------------------------------------------------------------------
// Filters and sorts: a structured, validated tree — never free-form SQL or JS.
// ---------------------------------------------------------------------------

export const databaseFilterOperatorSchema = z.enum([
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'is_empty',
  'is_not_empty',
  'greater_than',
  'less_than',
  'on_or_after',
  'on_or_before',
  /**
   * DATE only, and the reason the calendar can be a saved view at all: matches
   * every row whose span intersects the half-open window `[from, to)` passed as
   * `value: [fromIso, toIso]`. A point-in-time date (`isRange: false`) counts as
   * a zero-length span, so the operator works on both kinds of DATE property.
   *
   * Not expressible as two conditions in the tree: an overlap compares the
   * property's *start* against `to` and its *end* against `from`, so it reads
   * two columns of one property, which a single-column condition cannot do.
   */
  'overlaps',
]);
export type DatabaseFilterOperator = z.infer<typeof databaseFilterOperatorSchema>;

export const databaseFilterValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

export const databaseFilterConditionSchema = z.object({
  propertyId: idSchema,
  operator: databaseFilterOperatorSchema,
  /** Absent for `is_empty`/`is_not_empty`. */
  value: databaseFilterValueSchema.optional(),
});
export type DatabaseFilterCondition = z.infer<typeof databaseFilterConditionSchema>;

export interface DatabaseFilterGroup {
  combinator: 'and' | 'or';
  conditions: (DatabaseFilterCondition | DatabaseFilterGroup)[];
}

export const databaseFilterGroupSchema: z.ZodType<DatabaseFilterGroup> = z.lazy(() =>
  z.object({
    combinator: z.enum(['and', 'or']),
    conditions: z
      .array(z.union([databaseFilterConditionSchema, databaseFilterGroupSchema]))
      .max(20),
  }),
);

export const EMPTY_DATABASE_FILTER_GROUP: DatabaseFilterGroup = {
  combinator: 'and',
  conditions: [],
};

/**
 * Key of the row-title column wherever a column is named without a property:
 * its width in `columnWidths`, and a sort by the row's name. Not a property id:
 * the title lives on the row `Document` itself (ADR-011), so it has none, and
 * at five characters it can never collide with one (`idSchema` starts at eight).
 */
export const DATABASE_TITLE_COLUMN_KEY = 'title';

/**
 * One rule of a view's order. A view's `sorts` is a list in priority order:
 * the first rule decides, the next one only breaks its ties, and so on.
 * `propertyId` is a property of this database or `DATABASE_TITLE_COLUMN_KEY`
 * for the row's name (issue #296).
 */
export const databaseSortSchema = z.object({
  propertyId: z.union([idSchema, z.literal(DATABASE_TITLE_COLUMN_KEY)]),
  direction: z.enum(['asc', 'desc']),
});
export type DatabaseSort = z.infer<typeof databaseSortSchema>;

/**
 * A condition as a query request names it (issue #383): the column by id or
 * name, a SELECT or MULTI_SELECT value by option id or label. Resolved to ids
 * before the query is compiled; a saved view always stores the ids.
 */
export const databaseQueryFilterConditionSchema = databaseFilterConditionSchema.extend({
  propertyId: databaseNameOrIdSchema,
});

export const databaseQueryFilterGroupSchema: z.ZodType<DatabaseFilterGroup> = z.lazy(() =>
  z.object({
    combinator: z.enum(['and', 'or']),
    conditions: z
      .array(z.union([databaseQueryFilterConditionSchema, databaseQueryFilterGroupSchema]))
      .max(20),
  }),
);

/** A sort as a query request names it: a column id or name, or "title" (issue #383). */
export const databaseQuerySortSchema = databaseSortSchema.extend({
  propertyId: databaseNameOrIdSchema,
});

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export const databaseViewTypeSchema = z.enum(['TABLE', 'BOARD', 'GALLERY', 'CALENDAR']);
export type DatabaseViewType = z.infer<typeof databaseViewTypeSchema>;

export const databaseViewVisiblePropertySchema = z.object({
  propertyId: idSchema,
  visible: z.boolean(),
  orderKey: z.string(),
});

/**
 * TABLE only: how many lines a cell may show before its content is clamped.
 * The full value always stays reachable through the cell editor, so this is a
 * density choice, not a data limit.
 */
export const databaseRowHeightSchema = z.enum(['short', 'medium', 'tall']);
export type DatabaseRowHeight = z.infer<typeof databaseRowHeightSchema>;

/**
 * Column-width bounds in CSS pixels. The lower bound keeps a column wide
 * enough for its header menu. The upper one was 720 until issue #341: a long
 * text column ("Zusammenfassung") wants most of a full-width page, which on a
 * 1920 px screen is about 1600 px of table, so that is the bound now. Wider
 * than that, one column would push every other one out of any screen.
 */
export const DATABASE_COLUMN_MIN_WIDTH = 80;
export const DATABASE_COLUMN_MAX_WIDTH = 1600;
/**
 * The widest a column becomes by fitting it to its content (issue #277). It
 * stays at the old bound on purpose: a fit measures one unbroken line, and a
 * long text measured that way is wider than anybody reads in one line, so
 * fitting every column at once would turn each text column into a 1600 px
 * strip. Wider than this is a deliberate drag.
 */
export const DATABASE_COLUMN_FIT_MAX_WIDTH = 720;
export const DATABASE_COLUMN_DEFAULT_WIDTH = 180;
/**
 * CALENDAR only: which projection of the same rows the view draws.
 *
 * A mode is not a view type. All five read one `datePropertyId` and one saved
 * filter set, and differ only in the window they ask the API for and how they
 * lay the answer out, so switching one is a config change on the existing view
 * rather than a second view to keep in sync.
 */
export const databaseCalendarModeSchema = z.enum(['LIST', 'DAY', 'WEEK', 'MONTH', 'YEAR']);
export type DatabaseCalendarMode = z.infer<typeof databaseCalendarModeSchema>;

const databaseViewConfigFields = {
  visibleProperties: z.array(databaseViewVisiblePropertySchema),
  /** CALENDAR only: which DATE property to plot rows on. */
  datePropertyId: idSchema.nullable(),
  /**
   * CALENDAR only: the mode the view opens in. Stored on the view rather than
   * in the browser, because "remember the chosen view" has to survive a
   * different device, and because every surface reaches the same capability
   * (ADR-025): an agent reads and sets this through `exo_database_view_update`.
   */
  calendarMode: databaseCalendarModeSchema,
  /**
   * CALENDAR only (issue #408): a SELECT or MULTI_SELECT column whose option
   * colour fills each entry. Null or absent means the neutral look; a row
   * with an empty cell or several chosen options stays neutral too. Deleting
   * the column clears it, in the transaction that deletes the column.
   */
  colorPropertyId: idSchema.nullable(),
  /** GALLERY only: which FILES property supplies the card cover. */
  coverPropertyId: idSchema.nullable(),
  /**
   * TABLE only: column widths in CSS pixels, keyed by property id plus the
   * reserved `title` key. A column that is missing here uses
   * `DATABASE_COLUMN_DEFAULT_WIDTH`, so an untouched view needs no entries.
   */
  columnWidths: z.record(
    z.string().min(1).max(64),
    z.number().int().min(DATABASE_COLUMN_MIN_WIDTH).max(DATABASE_COLUMN_MAX_WIDTH),
  ),
  /** TABLE only: row density. */
  rowHeight: databaseRowHeightSchema,
  /**
   * TABLE only: whether the name column shows a row page's own icon in front
   * of its title (issue #348). Only a row that has an icon shows one; the
   * default icon is never drawn there. On unless a view switches it off.
   */
  showRowIcons: z.boolean(),
  /** BOARD only: hidden columns, their limit and their own order (issue #453). */
  boardColumns: databaseBoardColumnsSchema,
} as const;

/** Read shape: defaults fill in what a view stored before a field existed. */
export const databaseViewConfigSchema = z.object({
  ...databaseViewConfigFields,
  visibleProperties: databaseViewConfigFields.visibleProperties.default([]),
  datePropertyId: databaseViewConfigFields.datePropertyId.optional(),
  calendarMode: databaseViewConfigFields.calendarMode.default('MONTH'),
  colorPropertyId: databaseViewConfigFields.colorPropertyId.optional(),
  coverPropertyId: databaseViewConfigFields.coverPropertyId.optional(),
  columnWidths: databaseViewConfigFields.columnWidths.default({}),
  rowHeight: databaseViewConfigFields.rowHeight.default('short'),
  showRowIcons: databaseViewConfigFields.showRowIcons.default(true),
  boardColumns: databaseViewConfigFields.boardColumns.default({}),
});
export type DatabaseViewConfig = z.infer<typeof databaseViewConfigSchema>;

/**
 * Write shape: every field optional and **no defaults**.
 *
 * The update endpoint merges `config` shallowly onto the stored one, so a
 * default here would not mean "unchanged", it would mean "reset": a request
 * that only sets `columnWidths` would silently push `rowHeight` back to
 * `short`. Optional-without-default keeps an unmentioned field unmentioned.
 */
export const databaseViewConfigUpdateSchema = z.object({
  visibleProperties: databaseViewConfigFields.visibleProperties.optional(),
  datePropertyId: databaseViewConfigFields.datePropertyId.optional(),
  calendarMode: databaseViewConfigFields.calendarMode.optional(),
  colorPropertyId: databaseViewConfigFields.colorPropertyId.optional(),
  coverPropertyId: databaseViewConfigFields.coverPropertyId.optional(),
  columnWidths: databaseViewConfigFields.columnWidths.optional(),
  rowHeight: databaseViewConfigFields.rowHeight.optional(),
  showRowIcons: databaseViewConfigFields.showRowIcons.optional(),
  boardColumns: databaseViewConfigFields.boardColumns.optional(),
});

export const databaseViewSchema = z.object({
  id: idSchema,
  documentId: idSchema,
  type: databaseViewTypeSchema,
  name: z.string().trim().min(1).max(100),
  orderKey: z.string(),
  filters: databaseFilterGroupSchema,
  sorts: z.array(databaseSortSchema),
  groupByPropertyId: idSchema.nullable(),
  config: databaseViewConfigSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type DatabaseView = z.infer<typeof databaseViewSchema>;

export const createDatabaseViewRequestSchema = z.object({
  type: databaseViewTypeSchema,
  name: z.string().trim().min(1).max(100).default('Neue Ansicht'),
});
export type CreateDatabaseViewRequest = z.infer<typeof createDatabaseViewRequestSchema>;

export const updateDatabaseViewRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    filters: databaseFilterGroupSchema.optional(),
    sorts: z.array(databaseSortSchema).optional(),
    groupByPropertyId: idSchema.nullable().optional(),
    config: databaseViewConfigUpdateSchema.optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.filters !== undefined ||
      value.sorts !== undefined ||
      value.groupByPropertyId !== undefined ||
      value.config !== undefined,
    { message: 'At least one field must be provided' },
  );
export type UpdateDatabaseViewRequest = z.infer<typeof updateDatabaseViewRequestSchema>;

export const reorderDatabaseViewRequestSchema = z.object({
  afterViewId: idSchema.nullable(),
});
export type ReorderDatabaseViewRequest = z.infer<typeof reorderDatabaseViewRequestSchema>;

/**
 * `GET /api/documents/:documentId/properties` and `.../views`.
 *
 * These lived in `packages/mcp-tools/src/local-schemas.ts` while contracts was
 * frozen; they belong here, because every client that reads a database's schema
 * needs them, not only the tool catalogue.
 */
export const databasePropertyListResponseSchema = z.object({
  properties: z.array(databasePropertySchema),
});
export type DatabasePropertyListResponse = z.infer<typeof databasePropertyListResponseSchema>;

export const databaseViewListResponseSchema = z.object({
  views: z.array(databaseViewSchema),
});
export type DatabaseViewListResponse = z.infer<typeof databaseViewListResponseSchema>;

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/**
 * Value of a DATE property with `isRange: true`.
 *
 * `end` is nullable because an appointment without a stated end is a normal
 * thing to write down; the calendar renders it with a default duration rather
 * than inventing an end here. `allDay` is per value, not per property: the same
 * calendar holds birthdays and 14:00 meetings.
 */
export const databaseDateRangeValueSchema = z.object({
  start: isoDateTimeSchema,
  end: isoDateTimeSchema.nullable().default(null),
  allDay: z.boolean().default(false),
});
export type DatabaseDateRangeValue = z.infer<typeof databaseDateRangeValueSchema>;

export const databaseRowPropertyValueSchema = z.object({
  propertyId: idSchema,
  /**
   * A DATE property accepts a bare ISO string in both modes, so every existing
   * writer keeps working; it accepts and returns `databaseDateRangeValueSchema`
   * only when the property has `isRange: true` (see
   * `databaseDatePropertyConfigSchema`).
   */
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    databaseDateRangeValueSchema,
    z.null(),
  ]),
});
export type DatabaseRowPropertyValue = z.infer<typeof databaseRowPropertyValueSchema>;

/**
 * A value as a write names it (issue #383): the column by its id or by its
 * name, and a SELECT or MULTI_SELECT value by option id or label. The server
 * resolves both to ids before anything is stored and refuses what it cannot
 * resolve to exactly one; the answer carries the ids.
 */
export const databaseRowValueWriteSchema = databaseRowPropertyValueSchema.extend({
  propertyId: databaseNameOrIdSchema,
});

/**
 * The values of a write, as the list `[{ propertyId, value }]` every client
 * has always sent, or as an object from column (id or name) to value:
 * `{ "Status": "Erledigt", "Genre": ["Action"] }`. Both arrive as the list.
 */
export function databaseRowValuesWriteSchema(min: 0 | 1) {
  return z
    .union([
      z.array(databaseRowValueWriteSchema),
      z.record(z.string(), databaseRowPropertyValueSchema.shape.value),
    ])
    .transform((values): DatabaseRowPropertyValue[] =>
      Array.isArray(values)
        ? values
        : Object.entries(values).map(([propertyId, value]) => ({
            propertyId: propertyId.trim(),
            value,
          })),
    )
    .refine((values) => values.length >= min, { message: 'At least one value is required' })
    .refine((values) => values.every((entry) => entry.propertyId.length > 0), {
      message: 'A column name may not be empty',
    });
}

/**
 * What a FILES cell shows about one of its files (issue #245): the value
 * itself is a list of attachment ids, which no person and no model can read.
 * An id the list does not answer for is a file that is gone.
 */
export const databaseRowFileSchema = z.object({
  id: idSchema,
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().nonnegative(),
});
export type DatabaseRowFile = z.infer<typeof databaseRowFileSchema>;

/**
 * A file that a page made from a template or a duplicated row got as its own
 * (issues #316 and #414): it holds copies, never the source's files, so
 * nothing that happens to the source empties it.
 */
export const copiedCellFileSchema = z.object({
  /** The new page or row the copy hangs on. */
  rowId: idSchema,
  /** The FILES column, the same on both; null for a file of the page text or the cover. */
  propertyId: idSchema.nullable(),
  /** The source's file. */
  sourceAttachmentId: idSchema,
  /** The copy, now in the new row's cell. */
  attachmentId: idSchema,
});
export type CopiedCellFile = z.infer<typeof copiedCellFileSchema>;

/**
 * Somebody a row names (issue #314): in a PERSON value, or as the account that
 * created or last changed it. The name comes from the account itself, so a
 * person who has since left the workspace stays readable (`member: false`);
 * an id with no entry here is an account that was deleted. No address and no
 * role: a reader learns the name a cell already shows them, nothing more.
 */
export const databaseRowPersonSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** Whether the account is still a member of the row's workspace. */
  member: z.boolean(),
});
export type DatabaseRowPerson = z.infer<typeof databaseRowPersonSchema>;

/**
 * What an AI fill has to say about one cell (issue #237): its value is a
 * model's (`filled`, until anybody else writes it), a batch is about to fill it
 * (`pending`), or the latest attempt failed or found nothing, and nobody wrote
 * the cell since (`failed`, `empty`).
 */
export const databaseRowAiCellSchema = z.object({
  propertyId: idSchema,
  state: z.enum(['filled', 'pending', 'failed', 'empty']),
  runId: idSchema,
  /** When the value was written or the attempt ended; null while pending. */
  at: isoDateTimeSchema.nullable(),
  /** `failed` only: one of `AI_FILL_CELL_ERROR_CODES`. */
  errorCode: z.string().nullable(),
});
export type DatabaseRowAiCell = z.infer<typeof databaseRowAiCellSchema>;

/** One option a row's choice value names, readable (issue #383). */
export const databaseRowOptionSchema = z.object({
  id: idSchema,
  propertyId: idSchema,
  label: z.string(),
});
export type DatabaseRowOption = z.infer<typeof databaseRowOptionSchema>;

export const databaseRowSchema = z.object({
  document: documentSummarySchema,
  values: z.array(databaseRowPropertyValueSchema),
  /**
   * The files the row's FILES values name, once each, whichever column names
   * them (issue #245). Absent where a row is answered without them.
   */
  files: z.array(databaseRowFileSchema).optional(),
  /**
   * The people the row's PERSON, CREATED_BY and UPDATED_BY values name, once
   * each (issue #314). Absent where a database has no such column.
   */
  people: z.array(databaseRowPersonSchema).optional(),
  /** AI fill marks of this row's cells (issue #237). Absent when there are none. */
  aiCells: z.array(databaseRowAiCellSchema).optional(),
  /**
   * The options the row's SELECT and MULTI_SELECT values name, with their
   * labels (issue #383): `values` keeps the ids a write needs, this says what
   * they read as. Absent where a database has no choice column; a value
   * without an entry here names no option of its column.
   */
  options: z.array(databaseRowOptionSchema).optional(),
});
export type DatabaseRow = z.infer<typeof databaseRowSchema>;

/**
 * Answer to "is this document a database row, and if so what are its values?"
 * `row` is `null` when the document is not a `PAGE` whose parent is a
 * `COLLECTION` (ADR-011) — a plain page, a database itself, or a top-level
 * document all answer `null` here rather than a 404, because "not a row" is a
 * normal outcome for this question, not an error.
 */
export const documentRowResponseSchema = z.object({
  row: databaseRowSchema.nullable(),
  /**
   * The columns of the database the row belongs to, in the database's order
   * (issue #254), empty when `row` is null. Carried here rather than left to
   * `GET /api/documents/:collectionId/properties` because reading a row is the
   * whole of the right this answer needs: somebody a single row page was shared
   * with (ADR-044) may not open its database, and a value without its column's
   * name, type and options cannot be read at all.
   */
  properties: z.array(databasePropertySchema).default([]),
  /**
   * Whether the row's values hold text from outside this deployment (issue
   * #425): a calendar mirror's appointment, a value an AI fill wrote from a
   * file. See `foreignTextSchema`; `null` for a row of our own.
   */
  foreignText: foreignTextSchema.default(null),
});
export type DocumentRowResponse = z.infer<typeof documentRowResponseSchema>;

/**
 * The most rows one query answers with. Above the usual hundred, because a view
 * holds every row it shows and reads them again after a change (issue #447).
 */
export const DATABASE_ROWS_PAGE_MAX = 500;

export const queryDatabaseRowsRequestSchema = z.object({
  /** Omit to query ad hoc with inline filters/sorts instead of a saved view. */
  viewId: idSchema.optional(),
  /**
   * Narrows the answer further. Alongside `viewId` these are **added** to the
   * view's saved filters with `and`, never substituted for them: a calendar
   * asking for one week wants that week *of its own view*, and a client that
   * could replace a saved filter by naming the view would be able to read rows
   * the view was set up to hide.
   */
  filters: databaseQueryFilterGroupSchema.optional(),
  sorts: z.array(databaseQuerySortSchema).optional(),
  ...paginationSchema.shape,
  limit: z.coerce.number().int().min(1).max(DATABASE_ROWS_PAGE_MAX).default(20),
});
export type QueryDatabaseRowsRequest = z.infer<typeof queryDatabaseRowsRequestSchema>;

export const queryDatabaseRowsResponseSchema = z.object({
  rows: z.array(databaseRowSchema),
  nextCursor: z.string().nullable(),
  /** The same as `documentRowResponseSchema.foreignText`, for the rows returned. */
  foreignText: foreignTextSchema.default(null),
});
export type QueryDatabaseRowsResponse = z.infer<typeof queryDatabaseRowsResponseSchema>;

export const createDatabaseRowRequestSchema = z.object({
  title: documentTitleSchema.default('Unbenannt'),
  values: databaseRowValuesWriteSchema(0).default([]),
});
export type CreateDatabaseRowRequest = z.infer<typeof createDatabaseRowRequestSchema>;

export const updateDatabaseRowValuesRequestSchema = z.object({
  values: databaseRowValuesWriteSchema(1),
});
export type UpdateDatabaseRowValuesRequest = z.infer<typeof updateDatabaseRowValuesRequestSchema>;
