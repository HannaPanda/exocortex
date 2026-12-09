// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import {
  ACTIVE_BLOCK_MARKER_CLASS,
  ActiveBlockMarker,
  activeTextblockPos,
  codeLineAt,
  handleCoversCaret,
  markerBox,
  noteMarkerHandle,
  padToLineHeight,
  PARK_AFTER_MS,
  setActiveBlockMarker,
} from './active-block-marker';

/**
 * Issue #238: a line in the left margin beside the block the caret is in,
 * while the editor has the focus. What only a browser shows (the real
 * layout, the gutter, a phone) is in `e2e/tests/active-block-marker.spec.ts`.
 */

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function createEditor(content: string, options: { editable?: boolean } = {}): Editor {
  const host = document.createElement('div');
  document.body.append(host);
  const mount = document.createElement('div');
  host.append(mount);
  const editor = new Editor({
    element: mount,
    extensions: buildEditorExtensions({ additionalExtensions: [ActiveBlockMarker] }),
    content,
    editable: options.editable ?? true,
  });
  // jsdom lays nothing out, so it knows no positioned parent; the host
  // stands in for the one the page gives the editor.
  Object.defineProperty(editor.view.dom, 'offsetParent', { get: () => host });
  editors.push(editor);
  return editor;
}

/** Where the text `needle` starts, inside its text block. */
function posOf(editor: Editor, needle: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText && node.text?.includes(needle) === true) {
      found = pos + node.text.indexOf(needle);
      return false;
    }
    return true;
  });
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
}

function caretAt(editor: Editor, needle: string): void {
  const pos = posOf(editor, needle);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 1)),
  );
}

/** The name and text of the block `activeTextblockPos` picks. */
function activeBlock(editor: Editor): { type: string; text: string } | null {
  const pos = activeTextblockPos(editor.state);
  if (pos === null) return null;
  const node = editor.state.doc.nodeAt(pos);
  return node === null ? null : { type: node.type.name, text: node.textContent };
}

describe('activeTextblockPos', () => {
  it('is the paragraph the caret is in', () => {
    const editor = createEditor('<p>Erster</p><p>Zweiter</p>');
    caretAt(editor, 'Zweiter');
    expect(activeBlock(editor)).toEqual({ type: 'paragraph', text: 'Zweiter' });
  });

  it('is the innermost point of a nested list, not the list around it', () => {
    const editor = createEditor(
      '<ul><li><p>Oben</p><ul><li><p>Tief</p><ul><li><p>Tiefer</p></li></ul></li></ul></li></ul>',
    );
    caretAt(editor, 'Tiefer');
    expect(activeBlock(editor)).toEqual({ type: 'paragraph', text: 'Tiefer' });
    caretAt(editor, 'Tief');
    expect(activeBlock(editor)).toEqual({ type: 'paragraph', text: 'Tief' });
  });

  it('is the paragraph inside a table cell', () => {
    const editor = createEditor(
      '<table><tbody><tr><td><p>Links</p></td><td><p>Rechts</p></td></tr></tbody></table>',
    );
    caretAt(editor, 'Rechts');
    expect(activeBlock(editor)).toEqual({ type: 'paragraph', text: 'Rechts' });
  });

  it('is the code block, whose line is then found by codeLineAt', () => {
    const editor = createEditor('<pre><code>eins\nzwei\ndrei</code></pre>');
    caretAt(editor, 'zwei');
    expect(activeBlock(editor)?.type).toBe('codeBlock');
  });

  it('is a heading', () => {
    const editor = createEditor('<h2>Abschnitt</h2><p>Text</p>');
    caretAt(editor, 'Abschnitt');
    expect(activeBlock(editor)?.type).toBe('heading');
  });

  it('marks nothing for a selected block, the whole page or table cells', () => {
    const editor = createEditor(
      '<p>Davor</p><hr><table><tbody><tr><td><p>Links</p></td><td><p>Rechts</p></td></tr></tbody></table>',
    );
    let rule = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === 'horizontalRule') rule = offset;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, rule)),
    );
    expect(activeTextblockPos(editor.state)).toBeNull();

    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    expect(activeTextblockPos(editor.state)).toBeNull();

    // The cell around each paragraph: one level above the text block.
    const $left = editor.state.doc.resolve(posOf(editor, 'Links'));
    const $right = editor.state.doc.resolve(posOf(editor, 'Rechts'));
    editor.view.dispatch(
      editor.state.tr.setSelection(
        CellSelection.create(
          editor.state.doc,
          $left.before($left.depth - 1),
          $right.before($right.depth - 1),
        ),
      ),
    );
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    expect(activeTextblockPos(editor.state)).toBeNull();
  });
});

describe('codeLineAt', () => {
  const text = 'eins\nzwei zwei\n\ndrei\n';

  it('is the line the offset stands in, without its newline', () => {
    expect(codeLineAt(text, 0)).toEqual({ start: 0, end: 4 });
    expect(codeLineAt(text, 2)).toEqual({ start: 0, end: 4 });
    expect(codeLineAt(text, 7)).toEqual({ start: 5, end: 14 });
  });

  it('puts a caret behind a newline at the start of the next line', () => {
    expect(codeLineAt(text, 4)).toEqual({ start: 0, end: 4 });
    expect(codeLineAt(text, 5)).toEqual({ start: 5, end: 14 });
  });

  it('knows empty lines, the last one after a closing newline too', () => {
    expect(codeLineAt(text, 15)).toEqual({ start: 15, end: 15 });
    expect(codeLineAt(text, text.length)).toEqual({ start: text.length, end: text.length });
  });

  it('is the whole text of a block with one line, or none', () => {
    expect(codeLineAt('const a = 1;', 5)).toEqual({ start: 0, end: 12 });
    expect(codeLineAt('', 0)).toEqual({ start: 0, end: 0 });
  });
});

describe('markerBox', () => {
  it('spans the block, in the parent coordinates', () => {
    expect(markerBox({ top: 340.4, bottom: 388.6 }, 100)).toEqual({ top: 240, height: 48 });
  });

  it('never has a negative height', () => {
    expect(markerBox({ top: 20, bottom: 10 }, 0).height).toBe(0);
  });
});

describe('padToLineHeight', () => {
  // Issue #370: a caret's box is as tall as the font, a row as tall as the line.
  it('widens a row evenly to the line height', () => {
    expect(padToLineHeight({ top: 104, bottom: 120 }, 28)).toEqual({ top: 98, bottom: 126 });
  });

  it('leaves a row alone when the line height is unknown or smaller', () => {
    expect(padToLineHeight({ top: 104, bottom: 120 }, Number.NaN)).toEqual({
      top: 104,
      bottom: 120,
    });
    expect(padToLineHeight({ top: 104, bottom: 120 }, 10)).toEqual({ top: 104, bottom: 120 });
  });
});

describe('handleCoversCaret', () => {
  // Issue #363: the line steps back while the handle stands at its block.
  it('is the caret block itself or a block around it', () => {
    expect(handleCoversCaret({ pos: 10, nodeSize: 8 }, 10)).toBe(true);
    expect(handleCoversCaret({ pos: 0, nodeSize: 40 }, 12)).toBe(true);
  });

  it('is no block before or after it, and no hidden handle', () => {
    expect(handleCoversCaret({ pos: 0, nodeSize: 10 }, 10)).toBe(false);
    expect(handleCoversCaret({ pos: 20, nodeSize: 10 }, 10)).toBe(false);
    expect(handleCoversCaret(null, 10)).toBe(false);
  });
});

describe('ActiveBlockMarker', () => {
  /** Lets the plugin's frame run. */
  function nextFrame(): Promise<void> {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => {
        resolve();
      });
    });
  }

  /** Gives every element the same box; enough to tell shown from hidden. */
  function layOut(): void {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 120, width: 400, height: 24 }),
    );
  }

  function line(): HTMLElement | null {
    return document.querySelector<HTMLElement>(`.${ACTIVE_BLOCK_MARKER_CLASS}`);
  }

  function focus(editor: Editor): void {
    editor.view.dom.dispatchEvent(new FocusEvent('focus'));
  }

  function blur(editor: Editor): void {
    editor.view.dom.dispatchEvent(new FocusEvent('blur'));
  }

  it('stands beside the block while the editor has the focus, and goes with it', async () => {
    layOut();
    const editor = createEditor('<p>Erster</p><p>Zweiter</p>');
    caretAt(editor, 'Zweiter');
    focus(editor);
    await nextFrame();
    const marker = line();
    expect(marker?.dataset.visible).toBe('true');
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    // Block and parent share the stubbed box: the line starts at the top of
    // the parent and is as tall as the block.
    expect(marker?.style.top).toBe('0px');
    expect(marker?.style.height).toBe('24px');

    blur(editor);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('false');
  });

  it('parks a hidden line out of the page once it has faded, and comes back beside the block', async () => {
    // Issue #344: a hidden line left at its old place kept the page as long as
    // it was before the text rewrapped shorter.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const y = this.tagName === 'P' ? 900 : 100;
      return DOMRect.fromRect({ x: 0, y, width: 400, height: 24 });
    });
    const editor = createEditor('<p>Erster</p><p>Zweiter</p>');
    caretAt(editor, 'Zweiter');
    focus(editor);
    await nextFrame();
    expect(line()?.style.top).toBe('800px');

    blur(editor);
    await nextFrame();
    // It fades where it stood ...
    expect(line()?.dataset.visible).toBe('false');
    expect(line()?.style.top).toBe('800px');
    // ... and then takes no room in the page's length.
    await new Promise((resolve) => setTimeout(resolve, PARK_AFTER_MS + 50));
    expect(line()?.style.top).toBe('0px');
    expect(line()?.style.height).toBe('0px');

    focus(editor);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');
    expect(line()?.style.top).toBe('800px');
    expect(line()?.style.height).toBe('24px');
  });

  it('keeps its place when the focus comes back before the fade is over', async () => {
    layOut();
    const editor = createEditor('<p>Text</p>');
    caretAt(editor, 'Text');
    focus(editor);
    await nextFrame();
    blur(editor);
    await nextFrame();
    focus(editor);
    await nextFrame();
    await new Promise((resolve) => setTimeout(resolve, PARK_AFTER_MS + 50));
    expect(line()?.dataset.visible).toBe('true');
    expect(line()?.style.height).toBe('24px');
  });

  it('is not drawn before the editor has the focus', async () => {
    layOut();
    const editor = createEditor('<p>Text</p>');
    caretAt(editor, 'Text');
    await nextFrame();
    expect(line()?.dataset.visible ?? 'false').toBe('false');
  });

  it('is never drawn on a page that is only read', async () => {
    layOut();
    const editor = createEditor('<p>Text</p>', { editable: false });
    caretAt(editor, 'Text');
    focus(editor);
    await nextFrame();
    expect(line()?.dataset.visible ?? 'false').toBe('false');
  });

  it('goes when the reader switches it off, and comes back when switched on', async () => {
    layOut();
    const editor = createEditor('<p>Text</p>');
    caretAt(editor, 'Text');
    focus(editor);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');

    setActiveBlockMarker(editor.view, { enabled: false });
    await nextFrame();
    expect(line()?.dataset.visible).toBe('false');

    setActiveBlockMarker(editor.view, { enabled: true });
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');
  });

  it('runs beside only the caret row when the reader asks for the line (issue #370)', async () => {
    layOut();
    const editor = createEditor('<p>Ein langer Absatz, der umbricht</p>');
    caretAt(editor, 'umbricht');
    // The caret stands on the second row of the paragraph, 40 px below its top.
    const coords = vi
      .spyOn(editor.view, 'coordsAtPos')
      .mockReturnValue({ left: 10, right: 10, top: 160, bottom: 178 });
    focus(editor);
    await nextFrame();
    expect(line()?.style.height).toBe('24px');

    setActiveBlockMarker(editor.view, { span: 'line' });
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');
    expect(line()?.style.top).toBe('40px');
    expect(line()?.style.height).toBe('18px');

    // The caret moves on to the next row: the line goes with it.
    coords.mockReturnValue({ left: 10, right: 10, top: 182, bottom: 200 });
    editor.view.dispatch(editor.state.tr.setSelection(editor.state.selection));
    await nextFrame();
    expect(line()?.style.top).toBe('62px');

    setActiveBlockMarker(editor.view, { span: 'block' });
    await nextFrame();
    expect(line()?.style.top).toBe('0px');
    expect(line()?.style.height).toBe('24px');
  });

  it('hides for a selected block and leaves with the editor', async () => {
    layOut();
    const editor = createEditor('<p>Davor</p><hr><p>Danach</p>');
    caretAt(editor, 'Danach');
    focus(editor);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');

    let rule = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === 'horizontalRule') rule = offset;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, rule)),
    );
    await nextFrame();
    expect(line()?.dataset.visible).toBe('false');

    editor.destroy();
    expect(line()).toBeNull();
  });

  it('steps back while the block handle stands at the caret block or around it', async () => {
    // Issue #363: the handle and the line share the margin.
    layOut();
    const editor = createEditor('<p>Erster</p><ul><li><p>Punkt</p></li></ul>');
    caretAt(editor, 'Punkt');
    focus(editor);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');

    // The handle at the paragraph above leaves the line where it is.
    noteMarkerHandle(editor.view, 0);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');

    // At the list around the caret's point, the line steps back ...
    let list = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === 'bulletList') list = offset;
    });
    noteMarkerHandle(editor.view, list);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('false');

    // ... and comes back the moment the handle goes (a key, the pointer leaving).
    noteMarkerHandle(editor.view, null);
    await nextFrame();
    expect(line()?.dataset.visible).toBe('true');
  });
});
