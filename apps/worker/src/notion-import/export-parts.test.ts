import { describe, expect, it } from 'vitest';

import { isExportPart, MAX_BUFFERED_ARCHIVE_BYTES, openExport } from './export-parts';
import { buildExportTree } from './notion-export';
import { bufferZipSource, readZipEntry } from './zip-reader';
import { buildZip } from './zip-writer.test-support';

const ID_A = '0123456789abcdef0123456789abcdef';
const ID_B = 'fedcba9876543210fedcba9876543210';
const LIMIT = { maxDirectoryBytes: 1_000_000 };

async function text(opened: Awaited<ReturnType<typeof openExport>>, path: string): Promise<string> {
  const located = opened.byPath.get(path);
  if (located === undefined) throw new Error(`missing ${path}`);
  return (await readZipEntry(located.source, located.entry, { maxBytes: 1_000_000 })).toString(
    'utf8',
  );
}

describe('openExport (issue #390, stage 4)', () => {
  it('reads two parts as one export, the same directory in both', async () => {
    const first = buildZip([
      { name: `Projekte ${ID_A}.md`, content: '# Projekte' },
      { name: `Projekte ${ID_A}/Alpha ${ID_B}.md`, content: '# Alpha' },
    ]);
    const second = buildZip([
      { name: `Projekte ${ID_A}/bild.png`, content: 'png' },
      { name: `Notizen ${ID_B}.md`, content: '# Notizen' },
      // The same file in both parts: the first one read wins.
      { name: `Projekte ${ID_A}.md`, content: '# Doppelt' },
    ]);
    const opened = await openExport([bufferZipSource(first), bufferZipSource(second)], LIMIT);
    expect(opened.files.map((file) => file.name)).toEqual([
      `Projekte ${ID_A}.md`,
      `Projekte ${ID_A}/Alpha ${ID_B}.md`,
      `Projekte ${ID_A}/bild.png`,
      `Notizen ${ID_B}.md`,
    ]);
    expect(await text(opened, `Projekte ${ID_A}.md`)).toBe('# Projekte');
    expect(await text(opened, `Projekte ${ID_A}/bild.png`)).toBe('png');
    const tree = buildExportTree(opened.files);
    expect(tree.map((node) => node.title)).toEqual(['Notizen', 'Projekte']);
    expect(tree[1]?.children.map((node) => node.title)).toEqual(['Alpha', 'bild.png']);
  });

  it('opens a stored ZIP in the ZIP by ranges, and a small compressed one in memory', async () => {
    const stored = buildZip([{ name: `Innen ${ID_A}.md`, content: '# Innen' }]);
    const deflated = buildZip([{ name: `Gepackt ${ID_B}.md`, content: '# Gepackt' }]);
    const outer = buildZip([
      { name: 'Export-1234/Export-1234-Part-1.zip', content: stored, store: true },
      { name: 'Export-1234/Export-1234-Part-2.zip', content: deflated },
      // An attachment in a page's directory stays a file.
      { name: `Export-1234/Seite ${ID_A}/beilage.zip`, content: stored, store: true },
      { name: `Export-1234/Seite ${ID_A}.md`, content: '# Seite' },
    ]);
    const opened = await openExport([bufferZipSource(outer)], LIMIT);
    expect(opened.files.map((file) => [file.name, file.archive])).toEqual([
      [`Export-1234/Innen ${ID_A}.md`, undefined],
      [`Export-1234/Gepackt ${ID_B}.md`, undefined],
      [`Export-1234/Seite ${ID_A}/beilage.zip`, undefined],
      [`Export-1234/Seite ${ID_A}.md`, undefined],
    ]);
    expect(await text(opened, `Export-1234/Innen ${ID_A}.md`)).toBe('# Innen');
    expect(await text(opened, `Export-1234/Gepackt ${ID_B}.md`)).toBe('# Gepackt');
    const tree = buildExportTree(opened.files);
    expect(tree.map((node) => [node.kind, node.title])).toEqual([
      ['PAGE', 'Gepackt'],
      ['PAGE', 'Innen'],
      ['PAGE', 'Seite'],
    ]);
    expect(tree[2]?.children.map((node) => [node.kind, node.title])).toEqual([
      ['FILE', 'beilage.zip'],
    ]);
  });

  it('leaves a large compressed inner archive closed, with the reason, and a broken one too', async () => {
    // What decides is the size it unpacks to, not what it takes compressed.
    const big = Buffer.alloc(MAX_BUFFERED_ARCHIVE_BYTES + 1, 7);
    const inner = buildZip([{ name: 'gross.bin', content: big, store: true }]);
    const outer = buildZip([
      { name: 'Teil-1.zip', content: inner },
      { name: 'kaputt.zip', content: 'kein zip', store: true },
      { name: `Seite ${ID_A}.md`, content: '# Seite' },
    ]);
    const opened = await openExport([bufferZipSource(outer)], LIMIT);
    expect(opened.files.map((file) => [file.name, file.archive])).toEqual([
      ['Teil-1.zip', 'archive_compressed'],
      ['kaputt.zip', 'archive_unreadable'],
      [`Seite ${ID_A}.md`, undefined],
    ]);
    const tree = buildExportTree(opened.files);
    expect(tree.filter((node) => node.kind === 'ARCHIVE').map((node) => node.note)).toEqual([
      'archive_unreadable',
      'archive_compressed',
    ]);
  });

  it('tells a part from an attachment by the directory it lies in', () => {
    expect(isExportPart('Export-1234-Part-1.zip')).toBe(true);
    expect(isExportPart('Export-5c1a-11ee/Part-2.zip')).toBe(true);
    expect(isExportPart(`Seite ${ID_A}/anhang.zip`)).toBe(false);
    expect(isExportPart('Seite.md')).toBe(false);
  });
});
