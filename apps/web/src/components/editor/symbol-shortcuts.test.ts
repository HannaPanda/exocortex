// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import { SymbolShortcuts } from './symbol-shortcuts';

/**
 * Issue #380: `(/)`, `(x)` and the other codes become symbols while typing,
 * and Strg + Z right after brings the brackets back.
 */

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function createEditor(content: string, enabled = { current: true }): Editor {
  const mount = document.createElement('div');
  document.body.append(mount);
  const editor = new Editor({
    element: mount,
    extensions: buildEditorExtensions({
      additionalExtensions: [SymbolShortcuts.configure({ enabled: () => enabled.current })],
    }),
    content,
  });
  editors.push(editor);
  return editor;
}

/** Puts the caret at the end of the first text block. */
function caretAtEnd(editor: Editor): void {
  const { state } = editor;
  let end = 1;
  state.doc.descendants((node, pos) => {
    if (node.isTextblock && end === 1) end = pos + 1 + node.content.size;
    return end === 1;
  });
  editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, end)));
}

/** Types like a keyboard does: through `handleTextInput`, falling back to an insert. */
function type(editor: Editor, text: string): void {
  for (const character of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, character, () => view.state.tr.insertText(character, from, to)),
    );
    if (handled !== true) view.dispatch(view.state.tr.insertText(character, from, to));
  }
}

function pressUndo(editor: Editor): boolean {
  const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true });
  return editor.view.someProp('handleKeyDown', (handler) => handler(editor.view, event)) === true;
}

describe('symbol shortcuts (issue #380)', () => {
  it('turns every listed code into its symbol when the bracket closes', () => {
    const editor = createEditor('<p>Status</p>');
    caretAtEnd(editor);
    type(editor, ' (/) (x) (i) (?) (+) (-) (y) (n) (!) (*) (on) (flag)');
    expect(editor.state.doc.textContent).toBe('Status ✅ ❌ ℹ️ ❓ ➕ ➖ 👍 👎 ⚠️ ⭐ 💡 🚩');
  });

  it('leaves a code glued to a word, an unknown one and an upper-case one alone', () => {
    const editor = createEditor('<p>f</p>');
    caretAtEnd(editor);
    type(editor, '(x) (X) (z)');
    expect(editor.state.doc.textContent).toBe('f(x) (X) (z)');
  });

  it('brings the brackets back on Strg + Z right after, and only then', () => {
    const editor = createEditor('<p>Erledigt</p>');
    caretAtEnd(editor);
    type(editor, ' (/)');
    expect(editor.state.doc.textContent).toBe('Erledigt ✅');
    expect(pressUndo(editor)).toBe(true);
    expect(editor.state.doc.textContent).toBe('Erledigt (/)');
    // The caret stands behind the restored bracket, so typing goes on there.
    type(editor, '!');
    expect(editor.state.doc.textContent).toBe('Erledigt (/)!');

    type(editor, ' (x) a');
    expect(editor.state.doc.textContent).toBe('Erledigt (/)! ❌ a');
    // Something was typed since: Strg + Z is the ordinary history's again.
    expect(pressUndo(editor)).toBe(false);
  });

  it('does nothing in a code block or in inline code', () => {
    const editor = createEditor('<pre><code>x</code></pre>');
    caretAtEnd(editor);
    type(editor, ' (x)');
    expect(editor.state.doc.textContent).toBe('x (x)');

    const inline = createEditor('<p><code>a</code></p>');
    caretAtEnd(inline);
    type(inline, ' (x)');
    expect(inline.state.doc.textContent).toBe('a (x)');
  });

  it('follows the switch without rebuilding the editor', () => {
    const enabled = { current: false };
    const editor = createEditor('<p>A</p>', enabled);
    caretAtEnd(editor);
    type(editor, ' (y)');
    expect(editor.state.doc.textContent).toBe('A (y)');
    enabled.current = true;
    type(editor, ' (y)');
    expect(editor.state.doc.textContent).toBe('A (y) 👍');
  });
});
