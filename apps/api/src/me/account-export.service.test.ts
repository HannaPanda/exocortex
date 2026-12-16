import { describe, expect, it } from 'vitest';

import { toAccountExport } from './account-export.service';

/** How an export row reads to its owner (issue #150, ADR-128). */
describe('toAccountExport', () => {
  const now = new Date('2026-12-16T12:00:00.000Z');
  const ready = {
    id: 'exp1',
    status: 'READY' as const,
    requestedAt: new Date('2026-12-15T12:00:00.000Z'),
    startedAt: new Date('2026-12-15T12:00:01.000Z'),
    finishedAt: new Date('2026-12-15T12:01:00.000Z'),
    expiresAt: new Date('2026-12-22T12:01:00.000Z'),
    storageKey: 'account-exports/u/exp1-abc.zip',
    byteSize: 2048,
    counts: { pages: 3, comments: 1, junk: 'x', negative: -1 },
    errorCode: null,
  };

  it('names the download route while the archive is there, and never the storage key', () => {
    const entry = toAccountExport(ready, now);
    expect(entry).toMatchObject({
      status: 'ready',
      downloadPath: '/api/me/data-exports/exp1/download',
      counts: { pages: 3, comments: 1 },
    });
    expect(JSON.stringify(entry)).not.toContain('account-exports/');
  });

  it('answers an archive past its expiry as expired before the sweep reaches it', () => {
    const entry = toAccountExport(ready, new Date('2026-12-23T00:00:00.000Z'));
    expect(entry).toMatchObject({ status: 'expired', downloadPath: null });
  });

  it('offers nothing to download while it runs or after it failed', () => {
    expect(
      toAccountExport({ ...ready, status: 'RUNNING', storageKey: null }, now).downloadPath,
    ).toBe(null);
    expect(
      toAccountExport(
        { ...ready, status: 'FAILED', storageKey: null, errorCode: 'too_large' },
        now,
      ),
    ).toMatchObject({ status: 'failed', errorCode: 'too_large', downloadPath: null });
  });
});
