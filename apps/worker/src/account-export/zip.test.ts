import { describe, expect, it } from 'vitest';

import { bufferZipSource, readZipDirectory, readZipEntry } from '../notion-import/zip-reader';

import { createZip } from './zip';

/** The export's archive read back by the reader the Notion import trusts (issue #150). */
describe('createZip', () => {
  it('writes files a ZIP reader opens again byte for byte', async () => {
    const json = Buffer.from(`${JSON.stringify({ a: 'ä'.repeat(500) })}\n`, 'utf8');
    const markdown = Buffer.from('# Überschrift\n\nText', 'utf8');
    const empty = Buffer.alloc(0);
    const archive = createZip(
      [
        { name: 'manifest.json', content: json },
        { name: 'pages/team/überschrift-doc1.md', content: markdown },
        { name: 'empty.json', content: empty },
      ],
      new Date('2026-12-16T12:00:00Z'),
    );

    const source = bufferZipSource(archive);
    const entries = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
    expect(entries.map((entry) => entry.name)).toEqual([
      'manifest.json',
      'pages/team/überschrift-doc1.md',
      'empty.json',
    ]);
    const contents = await Promise.all(
      entries.map((entry) => readZipEntry(source, entry, { maxBytes: 1_000_000 })),
    );
    expect(contents[0]?.equals(json)).toBe(true);
    expect(contents[1]?.equals(markdown)).toBe(true);
    expect(contents[2]?.byteLength).toBe(0);
  });
});
