import { describe, expect, it } from 'vitest';

import { DEFAULT_OVERVIEW_LAYOUT } from './overview-layout';
import {
  applyWorkspaceOverviewLayoutPatch,
  combineOverviewLayout,
  overviewPinTargetKey,
  splitOverviewLayout,
  startPageEntryKeySchema,
  workspaceOverviewLayoutPatchSchema,
} from './overview-pins';

const A = 'pin:aaaaaaaa1' as const;
const B = 'pin:bbbbbbbb2' as const;

describe('pinned boxes among the fixed ones (issue #432)', () => {
  it('places pinned boxes after the fixed box they follow, by position', () => {
    const row = combineOverviewLayout(DEFAULT_OVERVIEW_LAYOUT, [
      { key: B, anchor: 'chats', position: 9, size: 'full', hidden: false },
      { key: A, anchor: null, position: 0, size: 'small', hidden: true },
    ]);
    expect(row.map((entry) => entry.block)).toEqual([
      A,
      'recent',
      'upcoming',
      'chats',
      B,
      'attention',
      'databases',
      'sections',
    ]);
    expect(row[0]).toEqual({ block: A, size: 'small', hidden: true });
  });

  it('treats an anchor it does not know as the start', () => {
    const row = combineOverviewLayout(DEFAULT_OVERVIEW_LAYOUT, [
      // @ts-expect-error -- a box a later version removed, read from an old row
      { key: A, anchor: 'gone', position: 3, size: 'medium', hidden: false },
    ]);
    expect(row[0]?.block).toBe(A);
  });

  it('splits a row back into the account layout and the anchors', () => {
    const row = combineOverviewLayout(DEFAULT_OVERVIEW_LAYOUT, []);
    const moved = applyWorkspaceOverviewLayoutPatch(
      [...row, { block: A, size: 'medium', hidden: false }],
      { order: [A, 'sections'] },
    );
    const split = splitOverviewLayout('wide', moved);
    expect(split.layout.width).toBe('wide');
    expect(split.layout.blocks.map((entry) => entry.block)).toEqual([
      'sections',
      'recent',
      'upcoming',
      'chats',
      'attention',
      'databases',
    ]);
    expect(split.pins).toEqual([
      { key: A, anchor: null, position: 0, size: 'medium', hidden: false },
    ]);
    // And back again: the same row.
    expect(combineOverviewLayout(split.layout, split.pins)).toEqual(moved);
  });

  it('changes size and visibility without moving anything', () => {
    const row = combineOverviewLayout(DEFAULT_OVERVIEW_LAYOUT, [
      { key: A, anchor: 'recent', position: 1, size: 'medium', hidden: false },
    ]);
    const changed = applyWorkspaceOverviewLayoutPatch(row, {
      blocks: [{ block: A, size: 'full', hidden: true }],
    });
    expect(changed.map((entry) => entry.block)).toEqual(row.map((entry) => entry.block));
    expect(changed[1]).toEqual({ block: A, size: 'full', hidden: true });
  });

  it('names a target by one key, a section apart from its page', () => {
    expect(overviewPinTargetKey({ kind: 'page', documentId: 'doc12345', blockId: null })).toBe(
      'page:doc12345',
    );
    expect(
      overviewPinTargetKey({ kind: 'page', documentId: 'doc12345', blockId: 'abcdefgh12' }),
    ).toBe('page:doc12345#abcdefgh12');
    expect(
      overviewPinTargetKey({ kind: 'database_view', databaseId: 'db123456', viewId: 'vw123456' }),
    ).toBe('view:vw123456');
  });

  it('accepts fixed and pinned keys and nothing else', () => {
    expect(startPageEntryKeySchema.safeParse('recent').success).toBe(true);
    expect(startPageEntryKeySchema.safeParse(A).success).toBe(true);
    expect(startPageEntryKeySchema.safeParse('pin:a/b').success).toBe(false);
    expect(startPageEntryKeySchema.safeParse('elsewhere').success).toBe(false);
    expect(workspaceOverviewLayoutPatchSchema.safeParse({ order: [A, A] }).success).toBe(false);
    expect(workspaceOverviewLayoutPatchSchema.safeParse({}).success).toBe(false);
  });
});
