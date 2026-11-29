// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { NodeRangeSelection } from '@tiptap/extension-node-range';
import { type Node as PmNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import { blockSelectionAt, deleteBlockRange } from './block-target';

/**
 * Issue #285: deleting a block from the handle's menu put the caret back where
 * it had been before the menu opened and scrolled there, so a heading deleted
 * in the middle of a long page sent the reader to the top.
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

/** Where the top-level block with this text starts. */
function blockAt(doc: PmNode, text: string): { from: number; to: number } {
  let range: { from: number; to: number } | null = null;
  doc.forEach((node, offset) => {
    if (node.textContent === text) range = { from: offset, to: offset + node.nodeSize };
  });
  if (range === null) throw new Error(`no block "${text}"`);
  return range;
}

describe('deleteBlockRange (issue #285)', () => {
  it('leaves the caret where the deleted block stood, not where it was before', () => {
    const instance = createEditor(
      '<p>Oben</p><p>Davor</p><h2>Überschrift</h2><p>Danach</p><p>Unten</p>',
    );
    // The caret the menu found: far away from the block, at the top.
    instance.commands.setTextSelection(1);

    deleteBlockRange(instance, blockAt(instance.state.doc, 'Überschrift'));

    const texts: string[] = [];
    instance.state.doc.forEach((node) => texts.push(node.textContent));
    expect(texts).toEqual(['Oben', 'Davor', 'Danach', 'Unten']);
    const { selection } = instance.state;
    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection.empty).toBe(true);
    expect(selection.$from.parent.textContent).toBe('Danach');
    expect(selection.$from.parentOffset).toBe(0);
  });

  it('puts the caret at the end of the block before when the last block goes', () => {
    const instance = createEditor('<p>Erster</p><p>Letzter</p>');
    instance.commands.setTextSelection(1);

    deleteBlockRange(instance, blockAt(instance.state.doc, 'Letzter'));

    const { selection } = instance.state;
    expect(selection.$from.parent.textContent).toBe('Erster');
    expect(selection.$from.parentOffset).toBe('Erster'.length);
  });
});

describe('blockSelectionAt (issue #289)', () => {
  it('selects a text block as a range over exactly that block', () => {
    const instance = createEditor('<p>Eins</p><p>Zwei</p><p>Drei</p>');
    const { from, to } = blockAt(instance.state.doc, 'Zwei');

    const selection = blockSelectionAt(instance.state.doc, from);

    expect(selection).toBeInstanceOf(NodeRangeSelection);
    expect(selection?.ranges.map((range) => [range.$from.pos, range.$to.pos])).toEqual([
      [from, to],
    ]);
  });

  it('selects a divider, which has no text, as a node', () => {
    const instance = createEditor('<p>Eins</p><hr><p>Drei</p>');
    let at = -1;
    instance.state.doc.forEach((node, offset) => {
      if (node.type.name === 'horizontalRule') at = offset;
    });

    const selection = blockSelectionAt(instance.state.doc, at);

    expect(selection).toBeInstanceOf(NodeSelection);
    expect(selection?.from).toBe(at);
  });

  it('takes one list point, not its whole list, and keeps that level when mapped', () => {
    const instance = createEditor('<ul><li><p>A</p></li><li><p>B</p></li></ul><p>Danach</p>');
    const list = instance.state.doc.child(0);
    const second = 1 + list.child(0).nodeSize;

    const selection = blockSelectionAt(instance.state.doc, second);
    expect(selection).toBeInstanceOf(NodeRangeSelection);
    const range = selection?.ranges[0];
    expect(range?.$from.pos).toBe(second);
    expect(range?.$to.pos).toBe(second + list.child(1).nodeSize);

    // Somebody types in the paragraph below: the selection stays on the point.
    const tr = instance.state.tr.setSelection(selection as NodeRangeSelection);
    tr.insertText('x', instance.state.doc.content.size - 1);
    expect(tr.selection.ranges).toHaveLength(1);
    expect(tr.selection.ranges[0]?.$from.pos).toBe(second);
  });
});
