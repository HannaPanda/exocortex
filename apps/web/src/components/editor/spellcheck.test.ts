// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import { setEditorSpellcheck, Spellcheck } from './spellcheck';

/**
 * Issue #294: the editable element tells the browser whether to check
 * spelling and in which language, from the reader's setting.
 */

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function createEditor(): Editor {
  const mount = document.createElement('div');
  document.body.append(mount);
  const editor = new Editor({
    element: mount,
    extensions: buildEditorExtensions({ additionalExtensions: [Spellcheck] }),
    content: '<p>Ein Satz.</p>',
  });
  editors.push(editor);
  return editor;
}

describe('spell check attributes (issue #294)', () => {
  it('checks by default and leaves the language to the page until it is known', () => {
    const editor = createEditor();
    expect(editor.view.dom.getAttribute('spellcheck')).toBe('true');
    expect(editor.view.dom.hasAttribute('lang')).toBe(false);
  });

  it('follows the setting without rebuilding the editor', () => {
    const editor = createEditor();
    const dom = editor.view.dom;
    setEditorSpellcheck(editor.view, { enabled: true, lang: 'de-CH' });
    expect(dom.getAttribute('lang')).toBe('de-CH');
    setEditorSpellcheck(editor.view, { enabled: false, lang: 'en-GB' });
    expect(dom.getAttribute('spellcheck')).toBe('false');
    expect(dom.getAttribute('lang')).toBe('en-GB');
    expect(editor.view.dom).toBe(dom);
  });

  it('keeps its attributes through ordinary typing', () => {
    const editor = createEditor();
    setEditorSpellcheck(editor.view, { enabled: false, lang: 'fr' });
    editor.commands.insertContent('encore');
    expect(editor.view.dom.getAttribute('spellcheck')).toBe('false');
    expect(editor.view.dom.getAttribute('lang')).toBe('fr');
  });
});
