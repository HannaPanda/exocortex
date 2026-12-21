import { describe, expect, it } from 'vitest';

import { type WorkspaceOverviewLayout } from '@exocortex/contracts';

import { describeOverviewLayout } from './overview-pins.js';

const layout: WorkspaceOverviewLayout = {
  workspaceId: 'ws123456',
  width: 'wide',
  blocks: [
    { block: 'pin:board1234', size: 'full', hidden: false },
    { block: 'recent', size: 'large', hidden: false },
    { block: 'pin:gone12345', size: 'medium', hidden: true },
  ],
  pins: [
    {
      id: 'board1234',
      key: 'pin:board1234',
      target: { kind: 'database_view', databaseId: 'db123456', viewId: 'vw123456' },
      available: true,
      title: 'Aufgaben',
      detail: 'Board',
      viewType: 'BOARD',
      icon: null,
      iconColor: null,
      createdAt: '2026-12-21T10:00:00.000Z',
    },
    {
      id: 'gone12345',
      key: 'pin:gone12345',
      target: { kind: 'page', documentId: 'pg123456', blockId: null },
      available: false,
      title: null,
      detail: null,
      viewType: null,
      icon: null,
      iconColor: null,
      createdAt: '2026-12-21T10:00:00.000Z',
    },
  ],
};

describe('the start page as an agent reads it (issue #432)', () => {
  it('lists every box in order and names the tool that reads a pinned one', () => {
    const text = describeOverviewLayout(layout);
    const lines = text.split('\n');
    expect(lines[0]).toContain('breit');
    expect(lines[1]).toContain('Ansicht „Board“ (Board) der Datenbank „Aufgaben“');
    expect(lines[1]).toContain('exo_database_query, documentId db123456, viewId vw123456');
    expect(lines[2]).toContain('Weitermachen (recent)');
    // A box that went dark names nothing about its target.
    expect(lines[3]).toContain('nicht mehr verfügbar');
    expect(lines[3]).toContain('ausgeblendet');
    expect(lines[3]).not.toContain('pg123456');
  });
});
