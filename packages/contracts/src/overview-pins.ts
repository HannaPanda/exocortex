import { z } from 'zod';

import { databaseViewTypeSchema } from './database-views';
import { documentLayoutSchema } from './documents';
import {
  OVERVIEW_BLOCKS,
  type OverviewBlock,
  overviewBlockSchema,
  type OverviewBlockSize,
  overviewBlockSizeSchema,
  type OverviewLayout,
} from './overview-layout';
import { idSchema } from './primitives';
import { blockIdSchema } from './transclusion';

/**
 * Boxes a person pins to the start page of a workspace (issue #432).
 *
 * The fixed boxes (#353, #375) are arranged once for every workspace, in
 * `User.overviewLayout`. A pinned box belongs to one workspace and one
 * person, shows exactly one thing (a view of a database, a saved query, a
 * page or a section of one) and is sized, moved and hidden like a fixed box.
 * It stores the reference only: what it shows is read as the reader on every
 * visit, so a permission that is gone, a page in the trash or a deleted view
 * make it say "nicht mehr verfügbar" instead of keeping a copy.
 *
 * On the start page the two kinds are one row of boxes. Each entry is named
 * by a key: a fixed box by its name (`recent`), a pinned one by `pin:<id>`.
 */

/** A person may pin this many boxes per workspace: a start page, not an index. */
export const MAX_OVERVIEW_PINS = 24;

export const OVERVIEW_PIN_KINDS = ['database_view', 'saved_query', 'page'] as const;
export const overviewPinKindSchema = z.enum(OVERVIEW_PIN_KINDS);
export type OverviewPinKind = z.infer<typeof overviewPinKindSchema>;

/** What a box shows. The ids are references, never a grant. */
export const overviewPinTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('database_view'),
    /** The database (a `COLLECTION` page). */
    databaseId: idSchema,
    /** One of its views. */
    viewId: idSchema,
  }),
  z.object({
    kind: z.literal('saved_query'),
    savedQueryId: idSchema,
  }),
  z.object({
    kind: z.literal('page'),
    documentId: idSchema,
    /**
     * A section (a heading addresses the whole section, ADR-045) or any other
     * block of the page; null for the whole page.
     */
    blockId: blockIdSchema.nullable().default(null),
  }),
]);
export type OverviewPinTarget = z.infer<typeof overviewPinTargetSchema>;

/** One string per target; the same target pinned twice is the same box. */
export function overviewPinTargetKey(target: OverviewPinTarget): string {
  switch (target.kind) {
    case 'database_view':
      return `view:${target.viewId}`;
    case 'saved_query':
      return `query:${target.savedQueryId}`;
    case 'page':
      return target.blockId === null
        ? `page:${target.documentId}`
        : `page:${target.documentId}#${target.blockId}`;
  }
}

/** How a box first appears: a board needs the room, a list or a section does not. */
export function defaultOverviewPinSize(target: OverviewPinTarget): OverviewBlockSize {
  return target.kind === 'database_view' ? 'full' : 'medium';
}

const PIN_KEY_PATTERN = /^pin:[^/?#\\%\s]{8,64}$/u;

export const overviewPinKeySchema = z
  .templateLiteral(['pin:', z.string().regex(/^[^/?#\\%\s]{8,64}$/u)])
  .describe('Eine angeheftete Box, als pin:<id>');
export type OverviewPinKey = z.infer<typeof overviewPinKeySchema>;

export function overviewPinKey(pinId: string): OverviewPinKey {
  return `pin:${pinId}`;
}

export function isOverviewPinKey(key: string): key is OverviewPinKey {
  return PIN_KEY_PATTERN.test(key);
}

/** A box on the start page: a fixed one by name, a pinned one as `pin:<id>`. */
export const startPageEntryKeySchema = z.union([overviewBlockSchema, overviewPinKeySchema]);
export type StartPageEntryKey = OverviewBlock | OverviewPinKey;

export const startPageEntrySchema = z.object({
  block: startPageEntryKeySchema,
  size: overviewBlockSizeSchema,
  hidden: z.boolean(),
});
export type StartPageEntry = z.infer<typeof startPageEntrySchema>;

/**
 * A pinned box as the reader may see it. `available` is false for a target
 * that is gone, in the trash, in another workspace or out of the reader's
 * reach, one answer for all of them, and then nothing about it is named.
 */
export const overviewPinSchema = z.object({
  id: idSchema,
  key: overviewPinKeySchema,
  target: overviewPinTargetSchema,
  available: z.boolean(),
  /** The database's, the saved query's or the page's title; null when unavailable. */
  title: z.string().nullable(),
  /** The view's name for a database view; null otherwise. */
  detail: z.string().nullable(),
  viewType: databaseViewTypeSchema.nullable(),
  icon: z.string().nullable(),
  iconColor: z.string().nullable(),
  createdAt: z.string(),
});
export type OverviewPin = z.infer<typeof overviewPinSchema>;

/**
 * The start page of one workspace as this person arranged it: the width,
 * every box in drawing order (fixed and pinned together), and what each
 * pinned box points at.
 */
export const workspaceOverviewLayoutSchema = z.object({
  workspaceId: idSchema,
  width: documentLayoutSchema,
  blocks: z.array(startPageEntrySchema),
  pins: z.array(overviewPinSchema),
});
export type WorkspaceOverviewLayout = z.infer<typeof workspaceOverviewLayoutSchema>;

const MAX_ENTRIES = OVERVIEW_BLOCKS.length + MAX_OVERVIEW_PINS;

function uniqueKeys(keys: readonly string[]): boolean {
  return new Set(keys).size === keys.length;
}

/**
 * A change to the start page of one workspace, the same shape as the
 * account's `overviewLayout` change (issue #375) with pinned boxes allowed
 * beside the fixed ones. `blocks` changes the size or visibility of what it
 * names and moves nothing; `order` moves: the boxes it names come first, in
 * the order given, and the rest follow in their current order.
 */
export const workspaceOverviewLayoutPatchSchema = z
  .object({
    width: documentLayoutSchema.optional(),
    order: z
      .array(startPageEntryKeySchema)
      .max(MAX_ENTRIES)
      .refine(uniqueKeys, { message: 'Each box may be named once' })
      .optional(),
    blocks: z
      .array(
        z.object({
          block: startPageEntryKeySchema,
          size: overviewBlockSizeSchema.optional(),
          hidden: z.boolean().optional(),
        }),
      )
      .max(MAX_ENTRIES)
      .refine((entries) => uniqueKeys(entries.map((entry) => entry.block)), {
        message: 'Each box may be named once',
      })
      .optional(),
  })
  .refine(
    (value) => value.width !== undefined || value.order !== undefined || value.blocks !== undefined,
    { message: 'Name the width, an order or at least one box' },
  );
export type WorkspaceOverviewLayoutPatch = z.infer<typeof workspaceOverviewLayoutPatchSchema>;

export const createOverviewPinRequestSchema = z.object({
  target: overviewPinTargetSchema,
  size: overviewBlockSizeSchema.optional(),
});
export type CreateOverviewPinRequest = z.infer<typeof createOverviewPinRequestSchema>;

/** `created` is false when the same target was pinned already; that box is answered. */
export const createOverviewPinResponseSchema = z.object({
  pin: overviewPinSchema,
  created: z.boolean(),
  layout: workspaceOverviewLayoutSchema,
});
export type CreateOverviewPinResponse = z.infer<typeof createOverviewPinResponseSchema>;

export const removeOverviewPinResponseSchema = z.object({
  removed: z.boolean(),
  layout: workspaceOverviewLayoutSchema,
});
export type RemoveOverviewPinResponse = z.infer<typeof removeOverviewPinResponseSchema>;

// -- placing pinned boxes among the fixed ones --------------------------------

/** Where a pinned box sits, as stored. */
export interface OverviewPinPlacement {
  key: OverviewPinKey;
  /** The fixed box it follows, or null at the very start. */
  anchor: OverviewBlock | null;
  position: number;
  size: OverviewBlockSize;
  hidden: boolean;
}

function asFixedBlock(value: string | null): OverviewBlock | null {
  const parsed = overviewBlockSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The fixed boxes and one workspace's pinned boxes as one row: pinned boxes
 * without an anchor first, then each fixed box followed by the pinned boxes
 * that name it, each group by position.
 */
export function combineOverviewLayout(
  layout: OverviewLayout,
  pins: readonly OverviewPinPlacement[],
): StartPageEntry[] {
  const sorted = [...pins].sort((a, b) => a.position - b.position);
  const fixed = new Set<string>(layout.blocks.map((entry) => entry.block));
  const after = (anchor: OverviewBlock | null): StartPageEntry[] =>
    sorted
      .filter((pin) => {
        const own = asFixedBlock(pin.anchor);
        const known = own !== null && fixed.has(own) ? own : null;
        return known === anchor;
      })
      .map((pin) => ({ block: pin.key, size: pin.size, hidden: pin.hidden }));
  const entries: StartPageEntry[] = after(null);
  for (const entry of layout.blocks) {
    entries.push(entry, ...after(entry.block));
  }
  return entries;
}

/**
 * Splits a row back into what is stored: the fixed boxes for the account,
 * and for each pinned box the fixed box it now follows and its place.
 */
export function splitOverviewLayout(
  width: OverviewLayout['width'],
  entries: readonly StartPageEntry[],
): { layout: OverviewLayout; pins: OverviewPinPlacement[] } {
  const blocks: OverviewLayout['blocks'] = [];
  const pins: OverviewPinPlacement[] = [];
  let anchor: OverviewBlock | null = null;
  entries.forEach((entry, position) => {
    const fixed = asFixedBlock(entry.block);
    if (fixed !== null) {
      blocks.push({ block: fixed, size: entry.size, hidden: entry.hidden });
      anchor = fixed;
      return;
    }
    if (isOverviewPinKey(entry.block)) {
      pins.push({ key: entry.block, anchor, position, size: entry.size, hidden: entry.hidden });
    }
  });
  return { layout: { width, blocks }, pins };
}

/**
 * Applies a change to a row; see `workspaceOverviewLayoutPatchSchema`. A key
 * the row does not hold is ignored here; the API refuses it before.
 */
export function applyWorkspaceOverviewLayoutPatch(
  entries: readonly StartPageEntry[],
  patch: Omit<WorkspaceOverviewLayoutPatch, 'width'>,
): StartPageEntry[] {
  const changes = new Map((patch.blocks ?? []).map((entry) => [entry.block, entry]));
  const changed = entries.map((entry) => {
    const change = changes.get(entry.block);
    return change === undefined
      ? entry
      : {
          block: entry.block,
          size: change.size ?? entry.size,
          hidden: change.hidden ?? entry.hidden,
        };
  });
  const order: readonly string[] = patch.order ?? [];
  const named = order.flatMap((key) => changed.filter((entry) => entry.block === key));
  return [...named, ...changed.filter((entry) => !order.includes(entry.block))];
}

/** The keys a change names, so the API can refuse one this row does not hold. */
export function overviewLayoutPatchKeys(
  patch: Omit<WorkspaceOverviewLayoutPatch, 'width'>,
): string[] {
  return [...(patch.order ?? []), ...(patch.blocks ?? []).map((entry) => entry.block)];
}
