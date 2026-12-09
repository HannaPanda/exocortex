import { describe, expect, it } from 'vitest';

import {
  applyOverviewLayoutPatch,
  DEFAULT_OVERVIEW_LAYOUT,
  normalizeOverviewLayout,
  overviewLayoutPatchSchema,
} from './overview-layout';

describe('overview layout (issue #375)', () => {
  it('reads anything unparseable as the default', () => {
    expect(normalizeOverviewLayout(null)).toEqual(DEFAULT_OVERVIEW_LAYOUT);
    expect(normalizeOverviewLayout('nonsense')).toEqual(DEFAULT_OVERVIEW_LAYOUT);
  });

  it('keeps what it knows and appends what is missing', () => {
    const layout = normalizeOverviewLayout({
      width: 'full',
      blocks: [
        { block: 'sections', size: 'small', hidden: true },
        { block: 'gone', size: 'small', hidden: false },
        { block: 'sections', size: 'full', hidden: false },
      ],
    });
    expect(layout.width).toBe('full');
    expect(layout.blocks[0]).toEqual({ block: 'sections', size: 'small', hidden: true });
    expect(layout.blocks).toHaveLength(DEFAULT_OVERVIEW_LAYOUT.blocks.length);
  });

  it('changes a block without moving it, and moves only through order', () => {
    const resized = applyOverviewLayoutPatch(DEFAULT_OVERVIEW_LAYOUT, {
      blocks: [{ block: 'databases', hidden: true }],
    });
    expect(resized.blocks.map((entry) => entry.block)).toEqual(
      DEFAULT_OVERVIEW_LAYOUT.blocks.map((entry) => entry.block),
    );
    expect(resized.blocks[4]).toEqual({ block: 'databases', size: 'full', hidden: true });

    const moved = applyOverviewLayoutPatch(resized, { order: ['attention', 'recent'] });
    expect(moved.blocks.map((entry) => entry.block)).toEqual([
      'attention',
      'recent',
      'upcoming',
      'chats',
      'databases',
      'sections',
    ]);
    expect(moved.blocks[4]?.hidden).toBe(true);
  });

  it('refuses a block named twice and an empty change', () => {
    expect(overviewLayoutPatchSchema.safeParse({ order: ['recent', 'recent'] }).success).toBe(
      false,
    );
    expect(overviewLayoutPatchSchema.safeParse({}).success).toBe(false);
  });
});
