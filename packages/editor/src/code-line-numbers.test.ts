// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';

import { codeLineStarts, setCodeLineNumbers } from './code-line-numbers';
import { buildEditorExtensions } from './extensions';

/**
 * Issue #321: pale line numbers beside a code block, drawn by the editor and
 * never part of the text. The look (hover, always, the margin) is CSS and is
 * proven in `e2e/tests/editor.spec.ts`.
 */

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function mount(html: string): Editor {
  editor = new Editor({ extensions: buildEditorExtensions(), content: html });
  return editor;
}

function numbers(target: Editor): string[] {
  return [...target.view.dom.querySelectorAll<HTMLElement>('.exocortex-code-line-number')].map(
    (element) => element.dataset.line ?? '',
  );
}

describe('codeLineStarts', () => {
  it('starts a line at the beginning and after every newline, an empty last one included', () => {
    expect(codeLineStarts('')).toEqual([0]);
    expect(codeLineStarts('a')).toEqual([0]);
    expect(codeLineStarts('ab\ncd')).toEqual([0, 3]);
    expect(codeLineStarts('ab\n\ncd\n')).toEqual([0, 3, 4, 7]);
  });
});

describe('code line numbers (issue #321)', () => {
  it('numbers every line of every code block, hover by default', () => {
    const target = mount(
      '<pre><code>one\ntwo\nthree</code></pre><p>x</p><pre><code>a</code></pre>',
    );
    expect(numbers(target)).toEqual(['1', '2', '3', '1']);
    expect(target.view.dom.getAttribute('data-code-line-numbers')).toBe('hover');
  });

  it('gives the block the width of its largest number', () => {
    const code = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    const target = mount(`<pre><code>${code}</code></pre>`);
    expect(target.view.dom.querySelector('pre')?.getAttribute('style')).toContain(
      '--code-line-digits: 2',
    );
  });

  it('keeps the numbers out of the text and the clipboard', () => {
    const target = mount('<pre><code>one\ntwo</code></pre>');
    const block = target.state.doc.firstChild;
    expect(block?.textContent).toBe('one\ntwo');
    const slice = target.state.doc.slice(0, target.state.doc.content.size);
    expect(target.view.serializeForClipboard(slice).text).toBe('one\ntwo');
    // The element holds no text of its own; the figure is drawn from data-line.
    expect(target.view.dom.querySelector('.exocortex-code-line-number')?.textContent).toBe('');
  });

  it('follows typing, and draws nothing when switched off', () => {
    const target = mount('<pre><code>one</code></pre>');
    target.commands.setTextSelection(4);
    target.commands.insertContent('\ntwo');
    expect(numbers(target)).toEqual(['1', '2']);
    setCodeLineNumbers(target.view, 'off');
    expect(numbers(target)).toEqual([]);
    expect(target.view.dom.getAttribute('data-code-line-numbers')).toBe('off');
    setCodeLineNumbers(target.view, 'always');
    expect(numbers(target)).toEqual(['1', '2']);
    expect(target.view.dom.getAttribute('data-code-line-numbers')).toBe('always');
  });
});
