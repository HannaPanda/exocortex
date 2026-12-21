import { z } from 'zod';

import { documentLayoutSchema } from './documents';

/**
 * How a person arranges the start page of a workspace (issue #375).
 *
 * It belongs to the person, not to the workspace, and it is one layout for
 * every workspace they open: half of the blocks are about the reader rather
 * than the pages (their chats, what is due in their calendar views), a
 * shared layout would let one member rearrange everybody else's landing
 * view, and a person in five workspaces wants their own order to be where
 * they expect it in all five. A workspace-wide default can join later as a
 * layer underneath without changing this shape.
 */

/** The blocks of the start page, in their default order. */
export const OVERVIEW_BLOCKS = [
  'recent',
  'upcoming',
  'chats',
  'attention',
  'databases',
  'sections',
] as const;
export const overviewBlockSchema = z.enum(OVERVIEW_BLOCKS);
export type OverviewBlock = z.infer<typeof overviewBlockSchema>;

/**
 * How much of a row a block takes on a wide screen: a third, a half, two
 * thirds or all of it. A block that ends up alone in its row grows to fill
 * it, so a hidden or empty neighbour never leaves a hole. A phone always
 * shows one column.
 */
export const OVERVIEW_BLOCK_SIZES = ['small', 'medium', 'large', 'full'] as const;
export const overviewBlockSizeSchema = z.enum(OVERVIEW_BLOCK_SIZES);
export type OverviewBlockSize = z.infer<typeof overviewBlockSizeSchema>;

export const overviewBlockLayoutSchema = z.object({
  block: overviewBlockSchema,
  size: overviewBlockSizeSchema,
  hidden: z.boolean(),
});
export type OverviewBlockLayout = z.infer<typeof overviewBlockLayoutSchema>;

/**
 * The whole arrangement, as the API answers it: every block exactly once, in
 * the order they are drawn, and the page's width with the same three steps a
 * page has (`narrow` is the start page as it always was).
 *
 * The `hidden` of `upcoming` is the account's `overviewUpcoming` read
 * backwards, so there is one switch for "Demnächst fällig" and not two.
 */
export const overviewLayoutSchema = z.object({
  width: documentLayoutSchema,
  blocks: z.array(overviewBlockLayoutSchema),
});
export type OverviewLayout = z.infer<typeof overviewLayoutSchema>;

const DEFAULT_SIZES: Record<OverviewBlock, OverviewBlockSize> = {
  recent: 'large',
  upcoming: 'small',
  chats: 'large',
  attention: 'small',
  databases: 'full',
  sections: 'full',
};

export const DEFAULT_OVERVIEW_LAYOUT: OverviewLayout = {
  width: 'narrow',
  blocks: OVERVIEW_BLOCKS.map((block) => ({ block, size: DEFAULT_SIZES[block], hidden: false })),
};

/**
 * A change to the arrangement. `blocks` changes the size or visibility of the
 * blocks it names and moves none of them; a field left out keeps its current
 * value, so an agent can hide one block without restating the others.
 * `order` moves: the blocks it names come first, in the order given, and the
 * rest follow in their current order.
 */
const uniqueBlocks =
  <T>(read: (entry: T) => OverviewBlock) =>
  (entries: T[]) =>
    new Set(entries.map(read)).size === entries.length;

export const overviewLayoutPatchSchema = z
  .object({
    width: documentLayoutSchema.optional(),
    order: z
      .array(overviewBlockSchema)
      .max(OVERVIEW_BLOCKS.length)
      .refine(
        uniqueBlocks((block: OverviewBlock) => block),
        {
          message: 'Each block may be named once',
        },
      )
      .optional(),
    blocks: z
      .array(
        z.object({
          block: overviewBlockSchema,
          size: overviewBlockSizeSchema.optional(),
          hidden: z.boolean().optional(),
        }),
      )
      .max(OVERVIEW_BLOCKS.length)
      .refine(
        uniqueBlocks((entry: { block: OverviewBlock }) => entry.block),
        {
          message: 'Each block may be named once',
        },
      )
      .optional(),
  })
  .refine(
    (value) => value.width !== undefined || value.order !== undefined || value.blocks !== undefined,
    { message: 'Name the width, an order or at least one block' },
  );
export type OverviewLayoutPatch = z.infer<typeof overviewLayoutPatchSchema>;

/**
 * Reads a stored or partial arrangement into a whole one. Anything that does
 * not parse (a block a later version removed, a row written by hand) falls
 * back to the default for that part rather than failing the page.
 */
export function normalizeOverviewLayout(stored: unknown): OverviewLayout {
  const parsed = z
    .object({ width: z.unknown().optional(), blocks: z.array(z.unknown()).optional() })
    .safeParse(stored);
  if (!parsed.success) return DEFAULT_OVERVIEW_LAYOUT;
  const width = documentLayoutSchema.safeParse(parsed.data.width);
  const seen = new Set<OverviewBlock>();
  const blocks: OverviewBlockLayout[] = [];
  for (const entry of parsed.data.blocks ?? []) {
    const block = overviewBlockLayoutSchema.safeParse(entry);
    if (!block.success || seen.has(block.data.block)) continue;
    seen.add(block.data.block);
    blocks.push(block.data);
  }
  for (const fallback of DEFAULT_OVERVIEW_LAYOUT.blocks) {
    if (!seen.has(fallback.block)) blocks.push(fallback);
  }
  return { width: width.success ? width.data : DEFAULT_OVERVIEW_LAYOUT.width, blocks };
}

/** Applies a change to an arrangement; see `overviewLayoutPatchSchema`. */
export function applyOverviewLayoutPatch(
  current: OverviewLayout,
  patch: OverviewLayoutPatch,
): OverviewLayout {
  const changes = new Map((patch.blocks ?? []).map((entry) => [entry.block, entry]));
  const changed = current.blocks.map((entry) => {
    const change = changes.get(entry.block);
    return change === undefined
      ? entry
      : {
          block: entry.block,
          size: change.size ?? entry.size,
          hidden: change.hidden ?? entry.hidden,
        };
  });
  const order = patch.order ?? [];
  const named = order.flatMap((block) => changed.filter((entry) => entry.block === block));
  return normalizeOverviewLayout({
    width: patch.width ?? current.width,
    blocks: [...named, ...changed.filter((entry) => !order.includes(entry.block))],
  });
}

/**
 * The arrangement as read: `upcoming` is hidden exactly when the account
 * switched "Demnächst fällig" off (`overviewUpcoming`), so there is one
 * switch and not two.
 */
export function overviewLayoutWithUpcoming(
  layout: OverviewLayout,
  overviewUpcoming: boolean,
): OverviewLayout {
  return {
    width: layout.width,
    blocks: layout.blocks.map((entry) =>
      entry.block === 'upcoming' ? { ...entry, hidden: !overviewUpcoming } : entry,
    ),
  };
}

/**
 * The arrangement as stored: the `hidden` of `upcoming` goes into
 * `overviewUpcoming`, and the stored layout keeps it visible.
 */
export function storableOverviewLayout(layout: OverviewLayout): {
  overviewLayout: OverviewLayout;
  overviewUpcoming: boolean;
} {
  const upcomingHidden = layout.blocks.find((entry) => entry.block === 'upcoming')?.hidden ?? false;
  return {
    overviewLayout: {
      width: layout.width,
      blocks: layout.blocks.map((entry) =>
        entry.block === 'upcoming' ? { ...entry, hidden: false } : entry,
      ),
    },
    overviewUpcoming: !upcomingHidden,
  };
}
