import { describe, expect, it } from 'vitest';

import { type ProseMirrorDocument } from './contract';
import { copyDocumentForNewPage, renameAttachments } from './document-copy';
import {
  proseMirrorJsonToYjsState,
  renameAttachmentsInState,
  yjsStateToProseMirrorJson,
} from './yjs';

function blockIdsOf(document: ProseMirrorDocument): string[] {
  const ids: string[] = [];
  const walk = (node: { attrs?: Record<string, unknown>; content?: unknown[] }): void => {
    const id = node.attrs?.blockId;
    if (typeof id === 'string') ids.push(id);
    for (const child of node.content ?? []) {
      walk(child as { attrs?: Record<string, unknown>; content?: unknown[] });
    }
  };
  walk(document);
  return ids;
}

const SOURCE: ProseMirrorDocument = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1, blockId: 'aaaaaaaaaaaa' },
      content: [{ type: 'text', text: 'Meeting' }],
    },
    {
      type: 'bulletList',
      attrs: { blockId: 'bbbbbbbbbbbb' },
      content: [
        {
          type: 'listItem',
          attrs: { blockId: 'cccccccccccc' },
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: 'dddddddddddd' },
              content: [
                {
                  type: 'text',
                  text: 'Punkt',
                  marks: [{ type: 'link', attrs: { href: 'https://example.org' } }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe('copyDocumentForNewPage', () => {
  it('gives every addressable block a new id', () => {
    const copy = copyDocumentForNewPage(SOURCE);
    const before = blockIdsOf(SOURCE);
    const after = blockIdsOf(copy.document);

    expect(after).toHaveLength(before.length);
    expect(after.every((id) => !before.includes(id))).toBe(true);
    expect(new Set(after).size).toBe(after.length);
  });

  it('leaves the source untouched', () => {
    copyDocumentForNewPage(SOURCE);
    expect(blockIdsOf(SOURCE)).toEqual([
      'aaaaaaaaaaaa',
      'bbbbbbbbbbbb',
      'cccccccccccc',
      'dddddddddddd',
    ]);
  });

  it('keeps text, structure and marks', () => {
    const copy = copyDocumentForNewPage(SOURCE);
    const heading = copy.document.content?.[0];
    expect(heading?.type).toBe('heading');
    expect(heading?.attrs?.level).toBe(1);
    expect(heading?.content?.[0]?.text).toBe('Meeting');

    const paragraph = copy.document.content?.[1]?.content?.[0]?.content?.[0];
    expect(paragraph?.content?.[0]?.marks?.[0]?.attrs?.href).toBe('https://example.org');
  });

  it('reports the attachments and databases the copy points at', () => {
    const copy = copyDocumentForNewPage({
      type: 'doc',
      content: [
        {
          type: 'pdf',
          attrs: { src: '/api/attachments/att123/download', name: 'Vertrag.pdf' },
        },
        { type: 'databaseEmbed', attrs: { documentId: 'db42', title: 'Aufgaben', viewId: null } },
      ],
    });

    expect(copy.attachmentIds).toEqual(['att123']);
    expect(copy.embeddedDatabaseIds).toEqual(['db42']);
  });

  it('gives a block without attributes an address', () => {
    const copy = copyDocumentForNewPage({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }],
    });
    const id = copy.document.content?.[0]?.attrs?.blockId;
    expect(typeof id).toBe('string');
    expect(copy.document.content?.[0]?.content?.[0]?.text).toBe('Hallo');
  });
});

describe('pointing a page at its own files (issue #414)', () => {
  const page: ProseMirrorDocument = {
    type: 'doc',
    content: [
      {
        type: 'image',
        attrs: {
          src: '/api/attachments/attOne/download',
          alt: 'Bild',
          blockId: 'aaaaaaaaaaaa',
        },
      },
      {
        type: 'paragraph',
        attrs: { blockId: 'bbbbbbbbbbbb' },
        content: [
          { type: 'text', text: 'Siehe ' },
          {
            type: 'text',
            text: 'Vertrag',
            marks: [{ type: 'link', attrs: { href: '/api/attachments/attTwo/download?direct=1' } }],
          },
          { type: 'text', text: ' und attOne' },
        ],
      },
      { type: 'image', attrs: { src: '/api/attachments/attLeft/download' } },
    ],
  };
  const ids = new Map([
    ['attOne', 'copyOne'],
    ['attTwo', 'copyTwo'],
  ]);
  const addresses = (document: ProseMirrorDocument): string[] =>
    [...JSON.stringify(document).matchAll(/attachments\/(\w+)\/download/g)].map(([, id]) => id!);

  it('finds the files of blocks and of links', () => {
    expect(copyDocumentForNewPage(page).attachmentIds).toEqual(['attOne', 'attTwo', 'attLeft']);
  });

  it('renames exactly the copied ones, wherever they stand', () => {
    const renamed = renameAttachments(page, ids);
    expect(addresses(renamed)).toEqual(['copyOne', 'copyTwo', 'attLeft']);
    expect(blockIdsOf(renamed)).toEqual(blockIdsOf(page));
    expect(JSON.stringify(renamed)).toContain(' und attOne');
    expect(addresses(page)).toEqual(['attOne', 'attTwo', 'attLeft']);
  });

  it('does the same in a stored state, and leaves one without them alone', () => {
    const state = proseMirrorJsonToYjsState(page);
    const before = yjsStateToProseMirrorJson(state);
    const renamed = renameAttachmentsInState(state, ids);
    expect(renamed).not.toBeNull();
    expect(yjsStateToProseMirrorJson(renamed!)).toEqual(renameAttachments(before, ids));
    expect(renameAttachmentsInState(renamed!, ids)).toBeNull();
  });
});
