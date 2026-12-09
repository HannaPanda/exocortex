// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { DOMParser as PmDOMParser, DOMSerializer } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';

import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';
import { buildEditorExtensions } from './extensions';
import {
  IMAGE_ALT_MAX_LENGTH,
  imageAttributesToMarkdown,
  normalizeImageAlt,
  parseImageAttributes,
  resolveImageAppearance,
  updateImageAt,
} from './image';
import { parseMarkdown } from './markdown/parse';
import { serializeMarkdown } from './markdown/serialize';
import { serializePlainText } from './plain-text';
import { getExocortexSchema, validateProseMirrorDocument } from './schema';
import { proseMirrorJsonToYjsState, yjsStateToProseMirrorJson } from './yjs';

function image(attrs: Record<string, unknown>): ProseMirrorNode {
  return { type: 'image', attrs: { src: '/api/attachments/abc/download', alt: 'Plan', ...attrs } };
}

function doc(...content: ProseMirrorNode[]): ProseMirrorDocument {
  return { type: 'doc', content };
}

function firstImage(document: ProseMirrorDocument): ProseMirrorNode | undefined {
  return document.content?.find((node) => node.type === 'image');
}

describe('image appearance in Markdown (issue #291)', () => {
  it('writes nothing extra for a picture shown as it is', () => {
    expect(serializeMarkdown(doc(image({}))).trim()).toBe('![Plan](/api/attachments/abc/download)');
  });

  it('writes size, frame and caption behind the image and reads them back', () => {
    const source = doc(
      image({ size: 'small', border: true, caption: 'Abb. 1: "Plan" mit *Stern* und [[Link]]' }),
    );
    const markdown = serializeMarkdown(source).trim();
    expect(markdown).toBe(
      '![Plan](/api/attachments/abc/download){size=small border=true ' +
        'caption="Abb. 1: \\"Plan\\" mit *Stern* und [[Link]]"}',
    );
    const parsed = firstImage(parseMarkdown(markdown).document);
    expect(resolveImageAppearance(parsed?.attrs)).toEqual({
      size: 'small',
      border: true,
      caption: 'Abb. 1: "Plan" mit *Stern* und [[Link]]',
    });
  });

  it('keeps the block id behind the attribute block', () => {
    const markdown = serializeMarkdown(doc(image({ size: 'large', blockId: 'bild12345678' })), {
      includeBlockIds: true,
    }).trim();
    expect(markdown).toBe('![Plan](/api/attachments/abc/download){size=large} ^bild12345678');
    const parsed = firstImage(parseMarkdown(markdown).document);
    expect(parsed?.attrs).toMatchObject({ size: 'large', blockId: 'bild12345678' });
  });

  it('leaves a brace that is not behind an image, or not an attribute block, as text', () => {
    const { document } = parseMarkdown('Mengen {a=b} sind gemeint.\n\n![x](/bild.png){kein Block}');
    expect(serializePlainText(document)).toContain('Mengen {a=b} sind gemeint.');
    expect(serializeMarkdown(document)).toContain('{kein Block}');
  });

  it('ignores unknown keys and refuses an unknown size', () => {
    expect(parseImageAttributes('{size=huge align=left border=true}', 0)?.change).toEqual({
      size: null,
      border: true,
    });
    expect(parseImageAttributes('{caption="offen}', 0)).toBeNull();
  });

  it('stores one line of caption, or none', () => {
    expect(imageAttributesToMarkdown({ caption: '  zwei\n Zeilen ' })).toBe(
      '{caption="zwei Zeilen"}',
    );
    expect(imageAttributesToMarkdown({ caption: '   ' })).toBe('');
  });
});

describe('image appearance in the schema, Yjs and search', () => {
  it('is valid and survives the Yjs state', () => {
    const source = doc(image({ size: 'medium', border: true, caption: 'Unterschrift' }));
    expect(validateProseMirrorDocument(source).valid).toBe(true);
    const back = firstImage(yjsStateToProseMirrorJson(proseMirrorJsonToYjsState(source)));
    expect(back?.attrs).toMatchObject({ size: 'medium', border: true, caption: 'Unterschrift' });
  });

  it('makes the caption searchable', () => {
    expect(serializePlainText(doc(image({ caption: 'Grundriss Erdgeschoss' })))).toContain(
      'Grundriss Erdgeschoss',
    );
  });

  it('draws a figure and reads it back from pasted HTML', () => {
    const schema = getExocortexSchema();
    const node = schema.nodeFromJSON(
      doc(image({ size: 'small', border: true, caption: 'Unterschrift' })),
    );
    const html = document.createElement('div');
    html.append(DOMSerializer.fromSchema(schema).serializeFragment(node.content));
    const figure = html.querySelector('figure[data-image]');
    expect(figure?.getAttribute('data-size')).toBe('small');
    expect(figure?.hasAttribute('data-border')).toBe(true);
    expect(figure?.querySelector('img')?.getAttribute('src')).toBe('/api/attachments/abc/download');
    expect(figure?.querySelector('img')?.hasAttribute('data-zoomable')).toBe(true);
    expect(figure?.querySelector('figcaption')?.textContent).toBe('Unterschrift');

    const parsed = PmDOMParser.fromSchema(schema).parse(html);
    expect(parsed.firstChild?.attrs).toMatchObject({
      src: '/api/attachments/abc/download',
      alt: 'Plan',
      size: 'small',
      border: true,
      caption: 'Unterschrift',
    });
  });
});

describe('updateImageAt', () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  it('changes only what it is given and keeps the image selected', () => {
    editor = new Editor({
      extensions: buildEditorExtensions(),
      content: doc({ type: 'paragraph' }, image({ caption: 'Alt' })),
    });
    const pos = 2;
    editor.commands.setNodeSelection(pos);
    const { tr } = editor.state;
    expect(updateImageAt(tr, pos, { size: 'large', border: true })).toBe(true);
    editor.view.dispatch(tr);
    expect(editor.state.doc.nodeAt(pos)?.attrs).toMatchObject({
      size: 'large',
      border: true,
      caption: 'Alt',
    });
    expect(editor.state.selection.from).toBe(pos);
    expect(updateImageAt(editor.state.tr, 0, { size: 'small' })).toBe(false);
  });

  it('writes the text alternative, and an empty one marks the picture as decoration', () => {
    editor = new Editor({
      extensions: buildEditorExtensions(),
      content: doc({ type: 'paragraph' }, image({})),
    });
    const pos = 2;
    let { tr } = editor.state;
    expect(updateImageAt(tr, pos, { alt: '  Grundriss\n Erdgeschoss ' })).toBe(true);
    editor.view.dispatch(tr);
    expect(editor.state.doc.nodeAt(pos)?.attrs.alt).toBe('Grundriss Erdgeschoss');
    expect(editor.view.dom.querySelector('img')?.getAttribute('alt')).toBe('Grundriss Erdgeschoss');

    ({ tr } = editor.state);
    updateImageAt(tr, pos, { alt: '   ' });
    editor.view.dispatch(tr);
    expect(editor.state.doc.nodeAt(pos)?.attrs.alt).toBe('');
    expect(editor.view.dom.querySelector('img')?.getAttribute('alt')).toBe('');
  });
});

describe('the text alternative (issue #368)', () => {
  it('is one line of bounded length', () => {
    expect(normalizeImageAlt(null)).toBe('');
    expect(normalizeImageAlt('a'.repeat(IMAGE_ALT_MAX_LENGTH + 5))).toHaveLength(
      IMAGE_ALT_MAX_LENGTH,
    );
  });

  it('draws a picture nobody described as decoration, never without alt', () => {
    const schema = getExocortexSchema();
    const node = schema.nodeFromJSON(doc(image({ alt: null })));
    const html = document.createElement('div');
    html.append(DOMSerializer.fromSchema(schema).serializeFragment(node.content));
    expect(html.querySelector('img')?.getAttribute('alt')).toBe('');
  });

  it('survives brackets in Markdown, and an empty one stays empty', () => {
    const tricky = doc(image({ alt: 'Plan [Entwurf] mit \\ Pfad' }));
    const markdown = serializeMarkdown(tricky);
    expect(firstImage(parseMarkdown(markdown).document)?.attrs?.alt).toBe(
      'Plan [Entwurf] mit \\ Pfad',
    );

    const decorative = serializeMarkdown(doc(image({ alt: '' })));
    expect(decorative.startsWith('![](')).toBe(true);
    expect(firstImage(parseMarkdown(decorative).document)?.attrs?.alt).toBe('');
  });
});
