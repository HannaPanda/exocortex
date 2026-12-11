import { describe, expect, it } from 'vitest';

import { fileTypesOf } from '../processors/notion-import';

import {
  fileBlock,
  fileKindOf,
  hasExportReferences,
  type LinkTargets,
  resolveArchivePath,
  resolveNotionMarkdown,
} from './notion-links';
import { bufferZipSource, readZipDirectory, streamZipEntry, ZipError } from './zip-reader';
import { buildZip } from './zip-writer.test-support';

const ALPHA = '6e1d8c3b5a7f4e2d9c1b3a5f7e9d2c4b';
const GONE = '1111111111111111111111111111111a';

const targets: LinkTargets = {
  pageAt: (path) =>
    path === `Projekte/Alpha ${ALPHA}.md` ? { documentId: 'doc-alpha', title: 'Alpha' } : null,
  pageByNotionId: (id) => (id === ALPHA ? { documentId: 'doc-alpha', title: 'Alpha' } : null),
  fileAt: (path) => {
    if (path === 'Projekte/bild.png') {
      return { embedUrl: '/api/attachments/a1/download', kind: 'image', name: 'bild.png' };
    }
    if (path === 'Projekte/Bericht.pdf') {
      return { embedUrl: '/api/attachments/a2/download', kind: 'pdf', name: 'Bericht.pdf' };
    }
    return null;
  },
};

describe('resolveNotionMarkdown', () => {
  it('points links, pictures and files at what they became', () => {
    const markdown = [
      `Siehe [Alpha](Alpha%20${ALPHA}.md) und [die Seite](https://www.notion.so/Alpha-${ALPHA}).`,
      '',
      '![](bild.png)',
      '',
      '[Bericht.pdf](Bericht.pdf)',
      '',
      `Weg: [Alt](Alt%20${GONE}.md), ![Skizze](skizze.png), [Web](https://example.org/x.md)`,
      '',
      '```',
      `[Alpha](Alpha%20${ALPHA}.md)`,
      '```',
      `Code \`[x](Alpha%20${ALPHA}.md)\` bleibt.`,
    ].join('\n');
    const resolved = resolveNotionMarkdown(markdown, `Projekte/Seite ${GONE}.md`, targets, {
      notImported: 'nicht importiert',
    });
    expect(resolved.markdown.split('\n')).toEqual([
      'Siehe [[Alpha]] und [[Alpha|die Seite]].',
      '',
      '![](/api/attachments/a1/download)',
      '',
      '',
      ':::pdf /api/attachments/a2/download Bericht.pdf',
      ':::',
      '',
      '',
      'Weg: Alt (nicht importiert), *Skizze (nicht importiert)*, [Web](https://example.org/x.md)',
      '',
      '```',
      `[Alpha](Alpha%20${ALPHA}.md)`,
      '```',
      `Code \`[x](Alpha%20${ALPHA}.md)\` bleibt.`,
    ]);
    expect(resolved.pageLinkTargets).toEqual([{ title: 'Alpha', documentId: 'doc-alpha' }]);
    expect([...resolved.shownFiles].sort()).toEqual(['Projekte/Bericht.pdf', 'Projekte/bild.png']);
  });

  it('knows which pages have anything to point elsewhere', () => {
    expect(hasExportReferences('[a](b.md)')).toBe(true);
    expect(hasExportReferences('[a](https://example.org) `[x](y.md)`')).toBe(false);
    expect(hasExportReferences('```\n![](x.png)\n```')).toBe(false);
  });

  it('resolves paths inside the archive and chooses blocks by type', () => {
    expect(resolveArchivePath('a/b/c.md', '../d%20e/f.png')).toBe('a/d e/f.png');
    expect(fileKindOf('image/webp')).toBe('image');
    expect(fileKindOf('application/pdf')).toBe('pdf');
    expect(fileKindOf('application/zip')).toBe('file');
    expect(fileBlock({ embedUrl: '/x', kind: 'file', name: 'a b.zip' })).toBe(
      ':::file /x a b.zip\n:::',
    );
  });
});

describe('streamZipEntry and fileTypesOf', () => {
  it('streams an entry by ranges and checks its checksum', async () => {
    const content = 'x'.repeat(50_000) + 'ende';
    const source = bufferZipSource(
      buildZip([
        { name: 'gross.txt', content },
        { name: 'roh.txt', content: 'stored bytes', store: true },
      ]),
    );
    const [deflated, stored] = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
    if (deflated === undefined || stored === undefined) throw new Error('entries missing');
    const read = async (entry: typeof deflated): Promise<string> => {
      const chunks: Buffer[] = [];
      for await (const chunk of streamZipEntry(source, entry, { rangeBytes: 7 })) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString('utf8');
    };
    expect(await read(deflated)).toBe(content);
    expect(await read(stored)).toBe('stored bytes');
    await expect(read({ ...stored, crc32: stored.crc32 ^ 1 })).rejects.toBeInstanceOf(ZipError);
  });

  it('sums the files by extension, most bytes first', () => {
    expect(
      fileTypesOf([
        { kind: 'FILE', path: 'a/b.PNG', byteSize: 10 },
        { kind: 'FILE', path: 'a/c.pdf', byteSize: 100 },
        { kind: 'FILE', path: 'a.dir/README', byteSize: 1 },
        { kind: 'PAGE', path: 'a.md', byteSize: 1_000 },
        { kind: 'FILE', path: 'd.png', byteSize: 5 },
      ]),
    ).toEqual([
      { extension: 'pdf', count: 1, bytes: 100 },
      { extension: 'png', count: 2, bytes: 15 },
      { extension: '', count: 1, bytes: 1 },
    ]);
  });
});
