import { describe, expect, it } from 'vitest';

import type { DatabaseProperty, DatabaseRow } from '@exocortex/contracts';

import { cellColumnsOf, describeWrittenValues, formatRowCell } from './database-cells.js';

const DB = 'collection_000001';
const PROPERTIES: DatabaseProperty[] = [
  {
    id: 'prop_status_00001',
    documentId: DB,
    type: 'SELECT',
    name: 'Sehstatus',
    orderKey: 'a0',
    config: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    options: [{ id: 'opt_seen_0000001', label: 'Gesehen', color: 'green', orderKey: 'a0' }],
  },
  {
    id: 'prop_genre_000001',
    documentId: DB,
    type: 'MULTI_SELECT',
    name: 'Genre',
    orderKey: 'a1',
    config: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    options: [
      { id: 'opt_scifi_000001', label: 'Science Fiction', color: 'blue', orderKey: 'a0' },
      { id: 'opt_action_00001', label: 'Action', color: 'red', orderKey: 'a1' },
    ],
  },
  {
    id: 'prop_notes_000001',
    documentId: DB,
    type: 'TEXT',
    name: 'Notiz',
    orderKey: 'a2',
    config: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    options: [],
  },
];

const ROW: DatabaseRow = {
  document: {
    id: 'row_000000000001',
    workspaceId: 'workspace_000001',
    parentId: DB,
    type: 'PAGE',
    title: 'Arrival',
    icon: null,
    orderKey: 'a0',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  } as unknown as DatabaseRow['document'],
  values: [
    { propertyId: 'prop_status_00001', value: 'opt_seen_0000001' },
    { propertyId: 'prop_genre_000001', value: ['opt_scifi_000001', 'opt_action_00001'] },
    { propertyId: 'prop_notes_000001', value: 'Gesehen' },
  ],
};

describe('choice cells as text (issue #383)', () => {
  it('shows a choice by label, and says when a value names no option', () => {
    const columns = cellColumnsOf(PROPERTIES);
    expect(formatRowCell(ROW, 'prop_genre_000001', ROW.values[1]?.value ?? null, columns)).toBe(
      'Science Fiction, Action',
    );
    expect(formatRowCell(ROW, 'prop_status_00001', 'Gesehen', columns)).toBe(
      '(keine Option dieser Spalte: Gesehen)',
    );
    expect(formatRowCell(ROW, 'prop_notes_000001', 'Gesehen', columns)).toBe('Gesehen');
  });

  it('lists the cells a write named, by the name it used', () => {
    expect(
      describeWrittenValues(ROW, PROPERTIES, [
        { propertyId: 'sehstatus' },
        { propertyId: 'Genre' },
      ]),
    ).toBe(
      '- Sehstatus (prop_status_00001): Gesehen\n' +
        '- Genre (prop_genre_000001): Science Fiction, Action',
    );
  });
});
