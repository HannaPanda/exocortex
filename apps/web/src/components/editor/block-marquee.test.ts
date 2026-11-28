// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { isNodeRangeSelection } from '@tiptap/extension-node-range';
import { type Selection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions, coreStructureBlocks } from '@exocortex/editor';

import {
  BLOCK_MARQUEE_HIT_ATTRIBUTE,
  BlockMarquee,
  blockMarqueeKey,
  marqueeRows,
  marqueeSelection,
  selectedSpans,
  touchedRowSpan,
} from './block-marquee';
import { BlockNodeRange } from './node-range';

/**
 * Issue #270: a frame drawn in the margin selects the blocks beside it as the
 * editor's ordinary block selection. The gesture itself needs a layout and is
 * proven in the browser (`e2e/tests/block-marquee.spec.ts`); here: which rows
 * there are, which ones a frame touches, and what selection they make.
 */

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function createEditor(content: string): Editor {
  editor = new Editor({
    extensions: buildEditorExtensions({ additionalExtensions: [BlockNodeRange, BlockMarquee] }),
    content,
  });
  return editor;
}

/** The selection from the row with text `from` to the row with text `to`. */
function select(instance: Editor, from: string, to: string, upward = false): Selection | null {
  const rows = marqueeRows(instance.state.doc);
  const first = rows.find((row) => row.node.textContent === from);
  const last = rows.find((row) => row.node.textContent === to);
  if (first === undefined || last === undefined) throw new Error('no such row');
  return marqueeSelection(instance.state.doc, first, last, upward);
}

/** The node types and texts a selection covers. */
function covered(instance: Editor, selection: Selection | null): string[] {
  if (selection === null) return [];
  return selectedSpans(selection).map((span) => {
    const node = instance.state.doc.nodeAt(span.from);
    return `${node?.type.name ?? '?'}:${node?.textContent ?? ''}`;
  });
}

describe('block marquee rows (issue #270)', () => {
  it('lists text blocks, blocks without text and tables, never their containers', () => {
    const instance = createEditor(
      '<p>Eins</p><ul><li><p>Zwei</p><ul><li><p>Drei</p></li></ul></li></ul><hr>' +
        '<blockquote><p>Vier</p></blockquote>' +
        '<table><tbody><tr><td><p>Zelle</p></td></tr></tbody></table><p>Fünf</p>',
    );

    expect(marqueeRows(instance.state.doc).map((row) => row.node.type.name)).toEqual([
      'paragraph',
      'paragraph',
      'paragraph',
      'horizontalRule',
      'paragraph',
      'table',
      'paragraph',
    ]);
  });
});

describe('rows the frame touches', () => {
  const rows = [
    { top: 0, bottom: 20 },
    { top: 30, bottom: 50 },
    null,
    { top: 55, bottom: 55 },
    { top: 60, bottom: 80 },
  ];

  it('takes every row the frame overlaps vertically', () => {
    expect(touchedRowSpan(rows, { top: 10, bottom: 35 })).toEqual({ first: 0, last: 1 });
    expect(touchedRowSpan(rows, { top: 40, bottom: 70 })).toEqual({ first: 1, last: 4 });
  });

  it('never touches a row that is not laid out', () => {
    expect(touchedRowSpan(rows, { top: 52, bottom: 58 })).toBeNull();
  });

  it('touches nothing outside the rows', () => {
    expect(touchedRowSpan(rows, { top: 90, bottom: 120 })).toBeNull();
  });
});

describe('the selection a frame makes', () => {
  it('selects the paragraphs between the first and the last row as a block range', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p><p>Vier</p>');
    const selection = select(instance, 'Zwei', 'Drei');

    expect(isNodeRangeSelection(selection)).toBe(true);
    expect(covered(instance, selection)).toEqual(['paragraph:Zwei', 'paragraph:Drei']);
  });

  it('selects a single empty line', () => {
    const instance = createEditor('<p>Eins</p><p></p><p>Drei</p>');
    const rows = marqueeRows(instance.state.doc);
    const empty = rows[1];
    if (empty === undefined) throw new Error('no empty row');
    const selection = marqueeSelection(instance.state.doc, empty, empty, false);

    expect(covered(instance, selection)).toEqual(['paragraph:']);
  });

  it('keeps the anchor where an upward frame started', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const down = select(instance, 'Eins', 'Zwei');
    const up = select(instance, 'Eins', 'Zwei', true);

    expect(down?.anchor).toBeLessThan(down?.head ?? 0);
    expect(up?.anchor).toBeGreaterThan(up?.head ?? 0);
    expect(covered(instance, up)).toEqual(covered(instance, down));
  });

  it('takes list points as points, each with its sub-points', () => {
    const instance = createEditor(
      '<ul><li><p>Eins</p></li><li><p>Zwei</p><ul><li><p>Unter</p></li></ul></li>' +
        '<li><p>Drei</p></li></ul>',
    );

    expect(covered(instance, select(instance, 'Eins', 'Zwei'))).toEqual([
      'listItem:Eins',
      'listItem:ZweiUnter',
    ]);
    expect(covered(instance, select(instance, 'Zwei', 'Zwei'))).toEqual(['listItem:ZweiUnter']);
    expect(covered(instance, select(instance, 'Zwei', 'Unter'))).toEqual(['listItem:ZweiUnter']);
    expect(covered(instance, select(instance, 'Unter', 'Unter'))).toEqual(['listItem:Unter']);
  });

  it('takes the whole list beside a paragraph, the level the two share', () => {
    const instance = createEditor('<p>Eins</p><ul><li><p>Zwei</p></li><li><p>Drei</p></li></ul>');

    expect(covered(instance, select(instance, 'Eins', 'Zwei'))).toEqual([
      'paragraph:Eins',
      'bulletList:ZweiDrei',
    ]);
  });

  it('selects a block without text alone, even beside another one', () => {
    const instance = createEditor('<p>Eins</p><hr><hr><p>Zwei</p>');
    const rows = marqueeRows(instance.state.doc);
    const second = rows[2];
    if (second === undefined) throw new Error('no second rule');
    const selection = marqueeSelection(instance.state.doc, second, second, false);

    expect(covered(instance, selection)).toEqual(['horizontalRule:']);
    expect(selection?.from).toBe(second.pos);
    expect(selection?.to).toBe(second.pos + 1);
  });

  it('runs from a block without text to the paragraph after it', () => {
    const instance = createEditor('<p>Eins</p><hr><p>Zwei</p><p>Drei</p>');
    const rows = marqueeRows(instance.state.doc);
    const rule = rows[1];
    const last = rows[2];
    if (rule === undefined || last === undefined) throw new Error('rows missing');

    expect(covered(instance, marqueeSelection(instance.state.doc, rule, last, false))).toEqual([
      'horizontalRule:',
      'paragraph:Zwei',
    ]);
  });
});

describe('what a marked selection is for', () => {
  it('deletes exactly the marked blocks', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p><p>Vier</p>');
    const selection = select(instance, 'Zwei', 'Drei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));
    instance.commands.deleteSelection();

    expect(instance.state.doc.childCount).toBe(2);
    expect(instance.state.doc.textContent).toBe('EinsVier');
  });

  it('converts the marked blocks through the toolbar’s own catalog entries', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const selection = select(instance, 'Eins', 'Zwei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));
    const heading = coreStructureBlocks.find((entry) => entry.id === 'heading-2');
    heading?.run(instance);

    expect(
      Array.from({ length: instance.state.doc.childCount }, (_, index) => {
        const child = instance.state.doc.child(index);
        return `${child.type.name}:${child.textContent}`;
      }),
    ).toEqual(['heading:Eins', 'heading:Zwei', 'paragraph:Drei']);
  });
});

describe('the marks while a frame is drawn', () => {
  it('marks the blocks without touching the document or the selection', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const before = instance.state.doc;
    const selectionBefore = instance.state.selection;
    const selection = select(instance, 'Zwei', 'Drei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(
      instance.state.tr.setMeta(blockMarqueeKey, { hits: selectedSpans(selection) }),
    );

    expect(instance.state.doc).toBe(before);
    expect(instance.state.selection.eq(selectionBefore)).toBe(true);
    const marked = instance.view.dom.querySelectorAll(`[${BLOCK_MARQUEE_HIT_ATTRIBUTE}]`);
    expect(Array.from(marked, (element) => element.textContent)).toEqual(['Zwei', 'Drei']);

    instance.view.dispatch(instance.state.tr.setMeta(blockMarqueeKey, { hits: [] }));
    expect(instance.view.dom.querySelectorAll(`[${BLOCK_MARQUEE_HIT_ATTRIBUTE}]`)).toHaveLength(0);
  });

  it('keeps the marks on their blocks when somebody writes above them', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const selection = select(instance, 'Drei', 'Drei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(
      instance.state.tr.setMeta(blockMarqueeKey, { hits: selectedSpans(selection) }),
    );
    instance.view.dispatch(instance.state.tr.insertText('Neu ', 1));

    const marked = instance.view.dom.querySelectorAll(`[${BLOCK_MARQUEE_HIT_ATTRIBUTE}]`);
    expect(Array.from(marked, (element) => element.textContent)).toEqual(['Drei']);
  });
});

describe('moving the marked blocks with the keyboard', () => {
  function press(instance: Editor, key: 'ArrowUp' | 'ArrowDown'): boolean {
    const event = new KeyboardEvent('keydown', {
      key,
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    });
    return (
      instance.view.someProp('handleKeyDown', (handler) => handler(instance.view, event)) ?? false
    );
  }

  function texts(instance: Editor): string[] {
    return Array.from(
      { length: instance.state.doc.childCount },
      (_, index) => instance.state.doc.child(index).textContent,
    );
  }

  it('moves the whole run past its neighbour and keeps it selected', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p><p>Vier</p>');
    const selection = select(instance, 'Zwei', 'Drei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));

    expect(press(instance, 'ArrowDown')).toBe(true);
    expect(texts(instance)).toEqual(['Eins', 'Vier', 'Zwei', 'Drei']);
    expect(isNodeRangeSelection(instance.state.selection)).toBe(true);
    expect(covered(instance, instance.state.selection)).toEqual([
      'paragraph:Zwei',
      'paragraph:Drei',
    ]);

    expect(press(instance, 'ArrowUp')).toBe(true);
    expect(press(instance, 'ArrowUp')).toBe(true);
    expect(texts(instance)).toEqual(['Zwei', 'Drei', 'Eins', 'Vier']);
    expect(covered(instance, instance.state.selection)).toEqual([
      'paragraph:Zwei',
      'paragraph:Drei',
    ]);
  });

  it('stops at the edge of the page and takes the key', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const selection = select(instance, 'Eins', 'Zwei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));

    expect(press(instance, 'ArrowUp')).toBe(true);
    expect(texts(instance)).toEqual(['Eins', 'Zwei', 'Drei']);
  });

  it('moves marked list points within their list', () => {
    const instance = createEditor(
      '<ul><li><p>Eins</p></li><li><p>Zwei</p></li><li><p>Drei</p></li></ul>',
    );
    const selection = select(instance, 'Eins', 'Zwei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));

    expect(press(instance, 'ArrowDown')).toBe(true);
    expect(instance.state.doc.textContent).toBe('DreiEinsZwei');
    expect(covered(instance, instance.state.selection)).toEqual(['listItem:Eins', 'listItem:Zwei']);
  });
});

describe('a marked range under somebody else’s change', () => {
  it('keeps its blocks when it is mapped', () => {
    const instance = createEditor(
      '<p>Davor</p><ul><li><p>Eins</p></li><li><p>Zwei</p></li><li><p>Drei</p></li></ul>',
    );
    const selection = select(instance, 'Eins', 'Zwei');
    if (selection === null) throw new Error('no selection');
    instance.view.dispatch(instance.state.tr.setSelection(selection));
    instance.view.dispatch(instance.state.tr.insertText('Neu ', 1));

    expect(covered(instance, instance.state.selection)).toEqual(['listItem:Eins', 'listItem:Zwei']);
  });
});
