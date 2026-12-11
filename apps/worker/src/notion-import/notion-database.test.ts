import { describe, expect, it } from 'vitest';

import {
  cellValue,
  inferColumnType,
  matchRowPages,
  parseCsv,
  parseNotionDate,
  parseReferences,
  readNotionTable,
  splitRowPage,
} from './notion-database';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks in quotes, CRLF and a BOM', () => {
    expect(
      parseCsv('﻿Name,Notiz\r\n"Eins, zwei","Er sagte ""ja""\nund ging"\r\nDrei,\r\n'),
    ).toEqual([
      ['Name', 'Notiz'],
      ['Eins, zwei', 'Er sagte "ja"\nund ging'],
      ['Drei', ''],
    ]);
  });
});

describe('parseNotionDate', () => {
  it.each([
    ['December 11, 2026', { start: '2026-12-11', end: null, hasTime: false }],
    ['Dec 1, 2026 3:05 PM', { start: '2026-12-01T15:05', end: null, hasTime: true }],
    ['May 5, 2026 12:00 AM', { start: '2026-05-05T00:00', end: null, hasTime: true }],
    ['2026-02-28', { start: '2026-02-28', end: null, hasTime: false }],
    ['2026/02/28 09:30', { start: '2026-02-28T09:30', end: null, hasTime: true }],
    ['11. März 2026', { start: '2026-03-11', end: null, hasTime: false }],
    [
      'December 1, 2026 → December 5, 2026',
      { start: '2026-12-01', end: '2026-12-05', hasTime: false },
    ],
  ])('reads %s', (value, expected) => {
    expect(parseNotionDate(value)).toEqual(expected);
  });

  it.each(['February 30, 2026', '12/11/2026', 'Montag', '2026-13-01', 'Dec 1, 2026 13:00 PM'])(
    'refuses %s',
    (value) => {
      expect(parseNotionDate(value)).toBeNull();
    },
  );
});

describe('inferColumnType', () => {
  it('types a column only when every value agrees', () => {
    expect(inferColumnType(['Yes', 'No', '']).type).toBe('CHECKBOX');
    expect(inferColumnType(['1', '2.5', '-3', '1,234.5']).type).toBe('NUMBER');
    expect(inferColumnType(['1', 'zwei']).type).toBe('TEXT');
    expect(inferColumnType(['https://a.example', 'http://b.example/x']).type).toBe('URL');
    expect(inferColumnType(['December 1, 2026', 'December 2, 2026 3:00 PM'])).toEqual({
      type: 'DATE',
      options: [],
      includeTime: true,
      isRange: false,
    });
    expect(inferColumnType(['', '']).type).toBe('TEXT');
  });

  it('takes repeating short values as a choice, and unique ones as text', () => {
    expect(inferColumnType(['Offen', 'Erledigt', 'Offen'])).toMatchObject({
      type: 'SELECT',
      options: ['Offen', 'Erledigt'],
    });
    expect(inferColumnType(['a, b', 'b', 'c, a'])).toMatchObject({
      type: 'MULTI_SELECT',
      options: ['a', 'b', 'c'],
    });
    expect(inferColumnType(['Eins', 'Zwei', 'Drei']).type).toBe('TEXT');
  });

  it('recognises a relation, and reads its cells as the pages they name', () => {
    const id = '6e1d8c3b5a7f4e2d9c1b3a5f7e9d2c4b';
    expect(parseReferences(`Alpha (Projekte%20x/Alpha%20${id}.md), Beta`)).toBeNull();
    const list = `Alpha (Projekte%20x/Alpha%20${id}.md), Gamma (https://www.notion.so/Gamma-${'b'.repeat(32)})`;
    expect(parseReferences(list)).toEqual([
      { title: 'Alpha', target: `Projekte%20x/Alpha%20${id}.md`, notionId: id },
      {
        title: 'Gamma',
        target: `https://www.notion.so/Gamma-${'b'.repeat(32)}`,
        notionId: 'b'.repeat(32),
      },
    ]);
    expect(inferColumnType([list, '']).type).toBe('RELATION');
    expect(inferColumnType(['Alpha (Alpha%20abc.md)', 'Alpha (Alpha%20abc.md)']).type).toBe(
      'RELATION',
    );
    expect(inferColumnType(['Rot (warm)', 'Blau (kalt)']).type).toBe('TEXT');
  });

  it('keeps the titles of a relation whose database stays behind', () => {
    const column = {
      index: 1,
      name: 'Projekt',
      type: 'TEXT' as const,
      options: [],
      includeTime: false,
      isRange: false,
      fromReferences: true,
    };
    expect(cellValue(column, 'Alpha (a.md), Beta (b.md)', new Map())).toBe('Alpha, Beta');
    expect(cellValue({ ...column, type: 'RELATION' }, 'Alpha (a.md)', new Map())).toBeUndefined();
  });
});

describe('readNotionTable and cellValue', () => {
  const table = readNotionTable(
    'Name,Status,Tags,Fällig,Erledigt,Name\nEins,Offen,"a, b","December 1, 2026",Yes,x\nZwei,Offen,a,,No,y\n',
  );

  it('keeps the first column as the title and names every other one once', () => {
    expect(table.titleName).toBe('Name');
    expect(table.columns.map((column) => [column.name, column.type])).toEqual([
      ['Status', 'SELECT'],
      ['Tags', 'MULTI_SELECT'],
      ['Fällig', 'DATE'],
      ['Erledigt', 'CHECKBOX'],
      ['Name (2)', 'TEXT'],
    ]);
    expect(table.rows.map((row) => row.title)).toEqual(['Eins', 'Zwei']);
  });

  it('turns cells into the values their columns take', () => {
    const [status, tags, , done] = table.columns;
    if (status === undefined || tags === undefined || done === undefined) throw new Error();
    const ids = new Map([
      ['Offen', 'o1'],
      ['a', 'ta'],
      ['b', 'tb'],
    ]);
    expect(cellValue(status, 'Offen', ids)).toBe('o1');
    expect(cellValue(status, 'Unbekannt', ids)).toBeUndefined();
    expect(cellValue(tags, 'a, b, a', ids)).toEqual(['ta', 'tb']);
    expect(cellValue(done, 'No', ids)).toBe(false);
    expect(cellValue(done, '', ids)).toBeUndefined();
    const range = { ...status, type: 'DATE' as const, isRange: true, includeTime: false };
    expect(cellValue(range, 'December 1, 2026 → December 3, 2026', ids)).toEqual({
      start: '2026-12-01',
      end: '2026-12-03',
      allDay: true,
    });
  });
});

describe('splitRowPage and matchRowPages', () => {
  const names = new Set(['Name', 'Status']);

  it('takes the property lines under the heading off the page, and nothing below', () => {
    expect(
      splitRowPage('# Eins\n\nStatus: Offen\n\nText\n\nStatus: bleibt', 'Datei', names),
    ).toEqual({
      title: 'Eins',
      properties: new Map([['Status', 'Offen']]),
      body: 'Text\n\nStatus: bleibt',
    });
    expect(splitRowPage('Nur Text: hier', 'Datei', names)).toEqual({
      title: 'Datei',
      properties: new Map(),
      body: 'Nur Text: hier',
    });
  });

  it('matches pages to rows by title, then by values, and names rows without a page', () => {
    const table = readNotionTable('Name,Status\nGleich,Offen\nGleich,Erledigt\nAllein,Offen\n');
    const { rowOf, unmatched } = matchRowPages(table, [
      { key: 'p1', title: 'Gleich', properties: new Map([['Status', 'Erledigt']]) },
      { key: 'p2', title: 'gleich', properties: new Map() },
      { key: 'p3', title: 'Fremd', properties: new Map() },
    ]);
    expect(rowOf).toEqual(
      new Map([
        ['p1', 1],
        ['p2', 0],
      ]),
    );
    expect(unmatched).toEqual([2]);
  });
});
