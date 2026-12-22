import { describe, expect, it } from 'vitest';

import { guidedPageWrite } from './run-guidance';

describe('guidedPageWrite (issue #431)', () => {
  it('names the page each change of text, title, place or standing is about', () => {
    for (const [method, path] of [
      ['POST', '/api/documents/d1/content'],
      ['POST', '/api/documents/d1/content/block'],
      ['POST', '/api/documents/d1/content/patch'],
      ['POST', '/api/documents/d1/content/section'],
      ['POST', '/api/documents/d1/content/extract-section'],
      ['POST', '/api/documents/d1/move'],
      ['PATCH', '/api/documents/d1/values'],
    ] as const) {
      expect(guidedPageWrite(method, path, {}), `${method} ${path}`).toEqual({
        documentIds: ['d1'],
        subtreeRootIds: [],
        snapshotId: null,
      });
    }
  });

  it('names the whole subtree that leaves or comes back into force, or changes workspace', () => {
    // Archiving or restoring a parent takes every page under it along
    // (issue #431, review of the first slice).
    for (const path of ['/api/documents/d1/archive', '/api/documents/d1/restore']) {
      expect(guidedPageWrite('POST', path, {}), path).toEqual({
        documentIds: ['d1'],
        subtreeRootIds: ['d1'],
        snapshotId: null,
      });
    }
    expect(guidedPageWrite('POST', '/api/documents/d1/move', { workspaceId: 'ws2' })).toEqual({
      documentIds: ['d1'],
      subtreeRootIds: ['d1'],
      snapshotId: null,
    });
    expect(
      guidedPageWrite('POST', '/api/documents/d1/move', { parentId: 'p1', workspaceId: 7 }),
    ).toEqual({ documentIds: ['d1'], subtreeRootIds: [], snapshotId: null });
    expect(guidedPageWrite('POST', '/api/documents/db1/rows/trash', { rowIds: ['r1'] })).toEqual({
      documentIds: ['r1'],
      subtreeRootIds: ['r1'],
      snapshotId: null,
    });
  });

  it('names the snapshot a restore takes its content from', () => {
    for (const suffix of ['restore', 'restore-blocks']) {
      expect(guidedPageWrite('POST', `/api/documents/d1/snapshots/s1/${suffix}`, {})).toEqual({
        documentIds: ['d1'],
        subtreeRootIds: [],
        snapshotId: 's1',
      });
    }
  });

  it('names a page whose title changes, and not one whose look changes', () => {
    expect(guidedPageWrite('PATCH', '/api/documents/d1', { title: 'x' })).toEqual({
      documentIds: ['d1'],
      subtreeRootIds: [],
      snapshotId: null,
    });
    expect(guidedPageWrite('PATCH', '/api/documents/d1', { description: null })).toMatchObject({
      documentIds: ['d1'],
    });
    expect(guidedPageWrite('PATCH', '/api/documents/d1', { layout: 'wide' })).toBeNull();
    expect(guidedPageWrite('PATCH', '/api/documents/d1', undefined)).toBeNull();
  });

  it('names every row a batch changes, from the body before validation', () => {
    expect(
      guidedPageWrite('PATCH', '/api/documents/db1/rows/values', { rowIds: ['r1', 'r2'] }),
    ).toEqual({ documentIds: ['r1', 'r2'], subtreeRootIds: [], snapshotId: null });
    // Anything that is not plainly a list of strings names no row; the
    // route's own validation refuses it.
    expect(guidedPageWrite('POST', '/api/documents/db1/rows/trash', { rowIds: ['r1', 7] })).toEqual(
      { documentIds: ['r1'], subtreeRootIds: ['r1'], snapshotId: null },
    );
    expect(guidedPageWrite('POST', '/api/documents/db1/rows/trash', { rowIds: 'r1' })).toEqual({
      documentIds: [],
      subtreeRootIds: [],
      snapshotId: null,
    });
  });

  it('names nothing for reads, new pages, comments, files and proposals', () => {
    for (const [method, path] of [
      ['GET', '/api/documents/d1/content'],
      ['GET', '/api/documents/d1/export/markdown'],
      ['POST', '/api/workspaces/ws1/documents'],
      ['POST', '/api/workspaces/ws1/import/markdown'],
      ['POST', '/api/documents/d1/comments'],
      ['POST', '/api/documents/d1/cover'],
      ['POST', '/api/documents/d1/rows/duplicate'],
      ['POST', '/api/documents/d1/snapshots'],
      ['POST', '/api/workspaces/ws1/changesets'],
      ['POST', '/api/templates/d1/pages'],
    ] as const) {
      expect(guidedPageWrite(method, path, { rowIds: ['r1'] }), `${method} ${path}`).toBeNull();
    }
  });

  it('decodes an escaped id and keeps a broken one as it came', () => {
    expect(guidedPageWrite('POST', '/api/documents/d%31/content', {})).toEqual({
      documentIds: ['d1'],
      subtreeRootIds: [],
      snapshotId: null,
    });
    expect(guidedPageWrite('POST', '/api/documents/%E0%A4%A/content', {})).toEqual({
      documentIds: ['%E0%A4%A'],
      subtreeRootIds: [],
      snapshotId: null,
    });
  });
});
