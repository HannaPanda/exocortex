// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import { linkAtCaret, linkAtPosition } from './link-hover';

function editorWithLink(): Editor {
  return new Editor({
    extensions: buildEditorExtensions(),
    content: '<p>Siehe <a href="https://example.com/">Beispiel</a> und mehr</p>',
  });
}

describe('linkAtCaret', () => {
  it('finds the link the caret stands in', () => {
    const editor = editorWithLink();
    // "Siehe " is six characters after the paragraph's opening at 1.
    editor.commands.setTextSelection(10);
    expect(linkAtCaret(editor.state)).toEqual({
      href: 'https://example.com/',
      documentId: null,
      from: 7,
      to: 15,
    });
    expect(linkAtPosition(editor.state, 7)?.from).toBe(7);
  });

  it('is null outside, at either edge and for a selection', () => {
    const editor = editorWithLink();
    editor.commands.setTextSelection(3);
    expect(linkAtCaret(editor.state)).toBeNull();
    editor.commands.setTextSelection(15);
    expect(linkAtCaret(editor.state)).toBeNull();
    editor.commands.setTextSelection({ from: 8, to: 10 });
    expect(linkAtCaret(editor.state)).toBeNull();
  });
});
