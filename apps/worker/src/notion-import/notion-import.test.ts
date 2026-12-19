import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildExportTree,
  leadingHeading,
  normalizeNotionMarkdown,
  splitNotionName,
  subtreeTotals,
} from './notion-export';
import { bufferZipSource, readZipDirectory, readZipEntry, ZipError } from './zip-reader';
import { buildZip } from './zip-writer.test-support';

const ID_A = '0123456789abcdef0123456789abcdef';
const ID_B = 'fedcba9876543210fedcba9876543210';
const ID_C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('readZipDirectory and readZipEntry', () => {
  const files = [
    { name: 'a.md', content: '# A\n\nÄpfel und Birnen' },
    { name: 'dir/b.txt', content: 'stored', store: true },
    { name: 'dir/c.md', content: 'x'.repeat(10_000) },
  ];

  it.each([false, true])('reads names, sizes and contents (zip64: %s)', async (zip64) => {
    const source = bufferZipSource(buildZip(files, { zip64 }));
    const entries = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
    expect(entries.map((entry) => [entry.name, entry.uncompressedSize])).toEqual([
      ['a.md', Buffer.byteLength('# A\n\nÄpfel und Birnen')],
      ['dir/b.txt', 6],
      ['dir/c.md', 10_000],
    ]);
    const texts = await Promise.all(
      entries.map(async (entry) =>
        (await readZipEntry(source, entry, { maxBytes: 1_000_000 })).toString('utf8'),
      ),
    );
    expect(texts[0]).toBe('# A\n\nÄpfel und Birnen');
    expect(texts[1]).toBe('stored');
    expect(texts[2]).toHaveLength(10_000);
  });

  it('reads an archive written by the zip tool, with a comment at the end', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'notion-zip-'));
    try {
      mkdirSync(join(directory, 'in', 'Sub'), { recursive: true });
      writeFileSync(join(directory, 'in', 'Seite.md'), '# Seite\n');
      writeFileSync(join(directory, 'in', 'Sub', 'Kind.md'), '# Kind\n');
      execFileSync('zip', ['-qr', '-z', '../out.zip', '.'], {
        cwd: join(directory, 'in'),
        input: 'ein Kommentar\n.\n',
      });
      const source = bufferZipSource(readFileSync(join(directory, 'out.zip')));
      const entries = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
      const page = entries.find((entry) => entry.name === 'Sub/Kind.md');
      expect(page).toBeDefined();
      if (page === undefined) return;
      expect((await readZipEntry(source, page, { maxBytes: 100 })).toString()).toBe('# Kind\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses what is not a ZIP, a directory over the limit and an entry over the limit', async () => {
    await expect(
      readZipDirectory(bufferZipSource(Buffer.from('nichts als Text, kein Archiv')), {
        maxDirectoryBytes: 1_000,
      }),
    ).rejects.toMatchObject({ code: 'not_a_zip' });
    const source = bufferZipSource(buildZip(files));
    await expect(readZipDirectory(source, { maxDirectoryBytes: 10 })).rejects.toMatchObject({
      code: 'directory_too_large',
    });
    const entries = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
    const big = entries[2];
    if (big === undefined) throw new Error('missing entry');
    await expect(readZipEntry(source, big, { maxBytes: 100 })).rejects.toBeInstanceOf(ZipError);
  });
});

describe('buildExportTree', () => {
  it('reads pages, sub-page folders, databases with their rows, files and inner archives', () => {
    const tree = buildExportTree([
      { name: `Export-1234/Projekte ${ID_A}.md`, size: 100 },
      { name: `Export-1234/Projekte ${ID_A}/Alpha ${ID_B}.md`, size: 50 },
      { name: `Export-1234/Projekte ${ID_A}/bild.png`, size: 2_000 },
      { name: `Export-1234/Projekte ${ID_A}/Aufgaben ${ID_C}.csv`, size: 30 },
      { name: `Export-1234/Projekte ${ID_A}/Aufgaben ${ID_C}_all.csv`, size: 40 },
      { name: `Export-1234/Projekte ${ID_A}/Aufgaben ${ID_C}/Zeile eins ${ID_B}.md`, size: 10 },
      { name: 'Export-1234/Lose Dateien/notiz.md', size: 5 },
      { name: 'Export-1234/Teil-2.zip', size: 9_000, archive: 'archive_compressed' },
      { name: `Export-1234/Projekte ${ID_A}/beilage.zip`, size: 300 },
      { name: 'Export-1234/__MACOSX/._x', size: 1 },
    ]);
    expect(tree.map((node) => [node.kind, node.title])).toEqual([
      ['FOLDER', 'Lose Dateien'],
      ['PAGE', 'Projekte'],
      ['ARCHIVE', 'Teil-2.zip'],
    ]);
    const projects = tree[1];
    if (projects === undefined) throw new Error('missing page');
    expect(projects.notionId).toBe(ID_A);
    expect(projects.children.map((node) => [node.kind, node.title, node.byteSize])).toEqual([
      ['PAGE', 'Alpha', 50],
      ['DATABASE', 'Aufgaben', 70],
      ['FILE', 'beilage.zip', 300],
      ['FILE', 'bild.png', 2_000],
    ]);
    expect(tree[2]?.note).toBe('archive_compressed');
    expect(projects.children[1]?.children.map((node) => node.title)).toEqual(['Zeile eins']);
    expect(subtreeTotals(projects)).toEqual({ bytes: 2_530, pages: 3, databases: 1, files: 2 });
  });

  // Issue #423: newer exports name the folder beside a page or database by
  // its title alone, without the Notion id its file carries.
  it('takes a folder named by the title alone as the rows of the database beside it', () => {
    const files = [
      { name: `Aufgaben ${ID_C}.csv`, size: 30 },
      { name: `Aufgaben/Zeile eins ${ID_A}.md`, size: 10 },
      { name: `Aufgaben/Zeile zwei ${ID_B}.md`, size: 20 },
      { name: 'Aufgaben/Zeile zwei/Anhang.pdf', size: 5 },
      { name: `Projekte ${ID_A}.md`, size: 100 },
      { name: `Projekte/Alpha ${ID_B}.md`, size: 50 },
    ];
    for (const order of [files, [...files].reverse()]) {
      const tree = buildExportTree(order);
      expect(tree.map((node) => [node.kind, node.title, node.children.length])).toEqual([
        ['DATABASE', 'Aufgaben', 2],
        ['PAGE', 'Projekte', 1],
      ]);
      const rows = tree[0]?.children ?? [];
      expect(rows.map((node) => [node.kind, node.title, node.path])).toEqual([
        ['PAGE', 'Zeile eins', `Aufgaben/Zeile eins ${ID_A}.md`],
        ['PAGE', 'Zeile zwei', `Aufgaben/Zeile zwei ${ID_B}.md`],
      ]);
      // A row's own folder without an id is found by the same rule, one level down.
      expect(rows[1]?.children.map((node) => [node.kind, node.path])).toEqual([
        ['FILE', 'Aufgaben/Zeile zwei/Anhang.pdf'],
      ]);
      expect(tree[1]?.children.map((node) => node.path)).toEqual([`Projekte/Alpha ${ID_B}.md`]);
    }
  });

  it('leaves a folder without an id alone when two files claim its title', () => {
    const files = [
      { name: `Liste ${ID_A}.md`, size: 10 },
      { name: `Liste ${ID_B}.csv`, size: 20 },
      { name: `Liste/Eintrag ${ID_C}.md`, size: 5 },
      { name: `Notiz ${ID_A}.md`, size: 10 },
      { name: `Notiz ${ID_B}.md`, size: 10 },
      { name: `Notiz/Kind ${ID_C}.md`, size: 5 },
    ];
    for (const order of [files, [...files].reverse()]) {
      const tree = buildExportTree(order);
      expect(tree.map((node) => [node.kind, node.title, node.children.length])).toEqual([
        ['FOLDER', 'Liste', 1],
        ['PAGE', 'Liste', 0],
        ['DATABASE', 'Liste', 0],
        ['FOLDER', 'Notiz', 1],
        ['PAGE', 'Notiz', 0],
        ['PAGE', 'Notiz', 0],
      ]);
    }
  });

  it('prefers the folder carrying the id, and a database with its `_all.csv` is one claimant', () => {
    const tree = buildExportTree([
      { name: `Alpha ${ID_A}.md`, size: 10 },
      { name: `Alpha ${ID_A}/Kind ${ID_B}.md`, size: 5 },
      { name: 'Alpha/lose.txt', size: 1 },
      { name: `Tabelle ${ID_C}.csv`, size: 10 },
      { name: `Tabelle ${ID_C}_all.csv`, size: 20 },
      { name: `Tabelle/Zeile ${ID_A}.md`, size: 5 },
    ]);
    expect(tree.map((node) => [node.kind, node.title, node.children.map((c) => c.path)])).toEqual([
      ['FOLDER', 'Alpha', ['Alpha/lose.txt']],
      ['PAGE', 'Alpha', [`Alpha ${ID_A}/Kind ${ID_B}.md`]],
      ['DATABASE', 'Tabelle', [`Tabelle/Zeile ${ID_A}.md`]],
    ]);
  });
});

describe('Notion names and Markdown', () => {
  it('splits the Notion id off a name', () => {
    expect(splitNotionName(`Mein Plan ${ID_A}`)).toEqual({ title: 'Mein Plan', notionId: ID_A });
    expect(splitNotionName('Ohne Kennung')).toEqual({ title: 'Ohne Kennung', notionId: null });
    expect(splitNotionName(ID_A)).toEqual({ title: ID_A, notionId: ID_A });
  });

  it('finds the leading heading', () => {
    expect(leadingHeading('\n# Ein langer Titel\n\nText')).toBe('Ein langer Titel');
    expect(leadingHeading('Text zuerst\n# Später')).toBeNull();
  });

  it('keeps the words of links into the export and leaves the rest alone', () => {
    const markdown = [
      `Siehe [Alpha](Projekte%20${ID_A}/Alpha%20${ID_B}.md) und [Web](https://example.org).`,
      `![](Projekte%20${ID_A}/bild.png)`,
      '![Logo](https://example.org/logo.png)',
      'Code: `[x](y.md)`',
      '```',
      '[bleibt](so.md)',
      '```',
    ].join('\r\n');
    expect(normalizeNotionMarkdown(markdown).split('\n')).toEqual([
      'Siehe Alpha und [Web](https://example.org).',
      '*bild*',
      '![Logo](https://example.org/logo.png)',
      'Code: `[x](y.md)`',
      '```',
      '[bleibt](so.md)',
      '```',
    ]);
  });
});
