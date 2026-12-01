// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import {
  answerInsertMode,
  latestAnswer,
  type PageInsertTarget,
  titleForAnswer,
} from '@/components/ai/page-insert';

import { answerInsertRange, insertMarkdownIntoEditor } from './answer-insert-target';

/**
 * Issue #308: an AI answer goes into the open page as content. Where it lands
 * is a pure decision over the document; the insertion is driven here on a real
 * editor, and the Yjs session with its undo in the browser
 * (`e2e/tests/chat-answer-insert.spec.ts`).
 */

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function createEditor(content: string): Editor {
  editor = new Editor({ extensions: buildEditorExtensions({}), content });
  return editor;
}

function blocks(instance: Editor): string[] {
  const names: string[] = [];
  instance.state.doc.forEach((node) => {
    names.push(`${node.type.name}:${node.textContent}`);
  });
  return names;
}

/** The position inside the text of the top-level block at `index`. */
function inside(instance: Editor, index: number): number {
  let position = 0;
  let found = -1;
  instance.state.doc.forEach((node, offset, at) => {
    if (at === index) found = offset + 1;
    position = offset;
  });
  return found === -1 ? position : found;
}

describe('answerInsertRange', () => {
  it('goes behind the block the cursor stands in, never into it', () => {
    const instance = createEditor('<p>Erster</p><p>Zweiter</p>');
    const cursor = inside(instance, 0) + 2;
    const range = answerInsertRange(instance.state.doc, cursor);
    expect(range.from).toBe(range.to);
    expect(range.from).toBe(instance.state.doc.firstChild?.nodeSize);
  });

  it('takes over the empty line the cursor stands on', () => {
    const instance = createEditor('<p>Erster</p><p></p><p>Dritter</p>');
    const range = answerInsertRange(instance.state.doc, inside(instance, 1));
    expect(range.to - range.from).toBe(2);
  });

  it('goes to the end without a cursor, taking over an empty last line', () => {
    const instance = createEditor('<p>Erster</p><p></p>');
    const size = instance.state.doc.content.size;
    expect(answerInsertRange(instance.state.doc, null)).toEqual({ from: size - 2, to: size });
  });
});

describe('insertMarkdownIntoEditor', () => {
  it('places formatted content with block ids, not the Markdown text', () => {
    const instance = createEditor('<p>Erster</p><p>Zweiter</p>');
    instance.commands.setTextSelection(inside(instance, 0) + 1);
    const inserted = insertMarkdownIntoEditor(instance, '## Ergebnis\n\n- eins\n- **zwei**', {
      atCursor: true,
    });
    expect(inserted).toBe(true);
    expect(blocks(instance)).toEqual([
      'paragraph:Erster',
      'heading:Ergebnis',
      'bulletList:einszwei',
      'paragraph:Zweiter',
    ]);
    const heading = instance.state.doc.child(1);
    expect(heading.attrs.blockId).toEqual(expect.any(String));
    expect(instance.getText()).not.toContain('**');
  });

  it('appends at the end when the reader was never in the text', () => {
    const instance = createEditor('<p>Erster</p><p>Zweiter</p>');
    insertMarkdownIntoEditor(instance, 'Antwort', { atCursor: false });
    expect(blocks(instance)).toEqual([
      'paragraph:Erster',
      'paragraph:Zweiter',
      'paragraph:Antwort',
    ]);
  });

  it('places nothing for an answer without content', () => {
    const instance = createEditor('<p>Erster</p>');
    expect(insertMarkdownIntoEditor(instance, '   ', { atCursor: false })).toBe(false);
    expect(blocks(instance)).toEqual(['paragraph:Erster']);
  });
});

describe('answerInsertMode', () => {
  const target = (editable: boolean): PageInsertTarget => ({
    documentId: 'doc1',
    editable,
    insert: () => true,
  });
  const context = (documentId: string | null) => ({
    documentId,
    workspaceId: 'ws1',
    fallbackTitle: 'Chat',
  });

  it('inserts into the open page the reader may change', () => {
    const mode = answerInsertMode(context('doc1'), new Map([['doc1', target(true)]]));
    expect(mode.kind).toBe('page');
  });

  it('refuses a page shared for reading only (ADR-092)', () => {
    const mode = answerInsertMode(context('doc1'), new Map([['doc1', target(false)]]));
    expect(mode.kind).toBe('readOnly');
  });

  it('says so for an open page without a text editor', () => {
    expect(answerInsertMode(context('doc1'), new Map()).kind).toBe('noText');
  });

  it('makes a new page in the chat workspace when no page is open', () => {
    expect(answerInsertMode(context(null), new Map())).toEqual({
      kind: 'newPage',
      workspaceId: 'ws1',
    });
  });
});

describe('titleForAnswer and latestAnswer', () => {
  it('leaves the title to a leading heading, else takes the chat title', () => {
    expect(titleForAnswer('# Plan\n\nText', 'Chat')).toBeUndefined();
    expect(titleForAnswer('Text', 'Chat über Pläne')).toBe('Chat über Pläne');
  });

  it('finds the newest answer with words', () => {
    expect(
      latestAnswer([
        { role: 'assistant', content: 'alt' },
        { role: 'user', content: 'Frage' },
        { role: 'assistant', content: 'neu' },
        { role: 'assistant', content: '' },
      ]),
    ).toBe('neu');
    expect(latestAnswer([{ role: 'user', content: 'Frage' }])).toBeNull();
  });
});
