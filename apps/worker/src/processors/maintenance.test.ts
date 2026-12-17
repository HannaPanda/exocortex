import { describe, expect, it } from 'vitest';

import { pruneSnapshotIds, SNAPSHOT_PRUNE_MAX_PER_RUN, snapshotsToThin } from './maintenance';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date('2026-08-09T12:00:00.000Z');
const fullCutoff = new Date(now.getTime() - 7 * DAY_MS);
const dailyCutoff = new Date(now.getTime() - 30 * DAY_MS);

function daysAgo(days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

describe('pruneSnapshotIds', () => {
  it('keeps everything inside the full-retention window', () => {
    const snapshots = [
      { id: 'a', createdAt: daysAgo(0) },
      { id: 'b', createdAt: daysAgo(3) },
      { id: 'c', createdAt: daysAgo(6.9) },
    ];

    expect(pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff })).toEqual([]);
  });

  it('deletes nothing when there is too little data to thin (a bucket of one)', () => {
    // One snapshot per day, well outside the full-retention window but each
    // one alone in its own day-bucket: nothing to prune from a bucket of one.
    const snapshots = [
      { id: 'a', createdAt: daysAgo(10) },
      { id: 'b', createdAt: daysAgo(15) },
      { id: 'c', createdAt: daysAgo(20) },
    ];

    expect(pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff })).toEqual([]);
  });

  it('keeps the newest snapshot per day and deletes the rest, in the daily tier', () => {
    const day = daysAgo(10);
    const snapshots = [
      { id: 'newest', createdAt: day },
      { id: 'older-same-day', createdAt: new Date(day.getTime() - 60 * 60 * 1000) },
      { id: 'oldest-same-day', createdAt: new Date(day.getTime() - 5 * 60 * 60 * 1000) },
    ];

    const deleted = pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff });

    expect(deleted.sort()).toEqual(['older-same-day', 'oldest-same-day']);
  });

  it('keeps the newest snapshot per week and deletes the rest, in the weekly tier', () => {
    const week = daysAgo(40);
    const snapshots = [
      { id: 'newest', createdAt: week },
      { id: 'same-week-1', createdAt: new Date(week.getTime() - 1 * DAY_MS) },
      { id: 'same-week-2', createdAt: new Date(week.getTime() - 2 * DAY_MS) },
      // A week and a half further back: a different epoch-week bucket, so
      // this one survives on its own.
      { id: 'different-week', createdAt: daysAgo(50) },
    ];

    const deleted = pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff });

    expect(deleted.sort()).toEqual(['same-week-1', 'same-week-2']);
  });

  it('does not care about input order: the newest in a bucket always wins', () => {
    const day = daysAgo(10);
    const snapshots = [
      { id: 'older', createdAt: new Date(day.getTime() - 60 * 60 * 1000) },
      { id: 'newest', createdAt: day },
    ];

    expect(pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff })).toEqual(['older']);
  });

  it('returns nothing for an empty list', () => {
    expect(pruneSnapshotIds([], { fullCutoff, dailyCutoff })).toEqual([]);
  });
});

describe('pruneSnapshotIds with a weekly limit (issue #150 stage 3)', () => {
  const snapshots = [
    { id: 'daily', createdAt: daysAgo(20) },
    { id: 'weekly-young', createdAt: daysAgo(40) },
    { id: 'weekly-old', createdAt: daysAgo(100) },
    { id: 'weekly-older', createdAt: daysAgo(200) },
  ];

  it('changes nothing without a limit, which is the default', () => {
    expect(pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff })).toEqual([]);
  });

  it('deletes every weekly version older than the limit, and nothing younger', () => {
    const weeklyCutoff = daysAgo(90);
    const deleted = pruneSnapshotIds(snapshots, { fullCutoff, dailyCutoff, weeklyCutoff });

    expect(deleted.sort()).toEqual(['weekly-old', 'weekly-older']);
  });

  it('leaves the newest version of a page to the caller: it goes into keep', () => {
    const only = [{ id: 'last', createdAt: daysAgo(400) }];
    const cutoffs = { fullCutoff, dailyCutoff, weeklyCutoff: daysAgo(90) };

    expect(pruneSnapshotIds(only, cutoffs)).toEqual(['last']);
    expect(snapshotsToThin(only, cutoffs, new Set(['last']), 100)).toEqual([]);
  });
});

describe('snapshotsToThin (issue #235)', () => {
  const cutoffs = { fullCutoff, dailyCutoff };
  // Twelve o'clock ten days back, and five versions in the hours before it:
  // the tier keeps the newest and offers the other five.
  const day = daysAgo(10);
  const sameDay = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5'].map((id, index) => ({
    id,
    createdAt: new Date(day.getTime() - index * 60 * 60 * 1000),
  }));

  it('never deletes a snapshot a write journal points at', () => {
    const deleted = snapshotsToThin(sameDay, cutoffs, new Set(['v2']), 100);
    expect(deleted.sort()).toEqual(['v1', 'v3', 'v4', 'v5']);
  });

  it('keeps the newest of the bucket even when an older one is protected', () => {
    const deleted = snapshotsToThin(sameDay, cutoffs, new Set(['v5']), 100);
    expect(deleted).not.toContain('v0');
    expect(deleted).not.toContain('v5');
  });

  it('stops at what is left of the run budget', () => {
    expect(snapshotsToThin(sameDay, cutoffs, new Set(), 2)).toHaveLength(2);
    expect(snapshotsToThin(sameDay, cutoffs, new Set(), 0)).toEqual([]);
  });

  it('takes a few hundred per run, not a backlog of a year', () => {
    expect(SNAPSHOT_PRUNE_MAX_PER_RUN).toBeGreaterThan(0);
    expect(SNAPSHOT_PRUNE_MAX_PER_RUN).toBeLessThanOrEqual(500);
  });
});
