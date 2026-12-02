// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorExtensions } from '@exocortex/editor';

import { pastedWebAddress, WebAddressPaste } from './web-address-paste';

/**
 * Issue #322: a pasted web address is written at once and gets its page's
 * title as its words once the API answers. The history step `Strg + Z` takes
 * back needs the Yjs undo manager, which only the browser has; it was
 * checked there by hand, because an end-to-end test would depend on a
 * foreign site answering.
 */

const ORIGIN = 'https://exocortex.app';
const ADDRESS = 'https://example.org/artikel?id=7';

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function createEditor(lookup: (address: string) => Promise<string | null>): Editor {
  editor = new Editor({
    extensions: buildEditorExtensions({
      additionalExtensions: [WebAddressPaste.configure({ origin: () => ORIGIN, lookup })],
    }),
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }] }],
    },
  });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return editor;
}

function paste(instance: Editor, text: string): boolean {
  const event = {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') },
    preventDefault: () => undefined,
  } as unknown as ClipboardEvent;
  return (
    instance.view.someProp('handlePaste', (handler) =>
      handler(instance.view, event, Slice.empty),
    ) ?? false
  );
}

function links(instance: Editor): { text: string; href: unknown }[] {
  const found: { text: string; href: unknown }[] = [];
  instance.state.doc.descendants((node) => {
    const mark = node.marks.find((candidate) => candidate.type.name === 'link');
    if (node.isText && mark !== undefined)
      found.push({ text: node.text ?? '', href: mark.attrs.href });
  });
  return found;
}

/** A lookup the test answers when it wants to. */
function deferred(): {
  lookup: () => Promise<string | null>;
  answer: (title: string | null) => Promise<void>;
} {
  let resolve: (title: string | null) => void = () => undefined;
  const promise = new Promise<string | null>((done) => {
    resolve = done;
  });
  return {
    lookup: () => promise,
    answer: async (title) => {
      resolve(title);
      await new Promise((done) => setTimeout(done, 0));
    },
  };
}

describe('pastedWebAddress', () => {
  it('takes exactly one http(s) address of another site', () => {
    expect(pastedWebAddress(` ${ADDRESS} `, ORIGIN)).toBe(ADDRESS);
    expect(pastedWebAddress('http://example.org', ORIGIN)).toBe('http://example.org');
    expect(pastedWebAddress(`${ORIGIN}/arbeitsbereich/x`, ORIGIN)).toBe(null);
    expect(pastedWebAddress(`${ADDRESS} und mehr`, ORIGIN)).toBe(null);
    expect(pastedWebAddress('mailto:a@example.org', ORIGIN)).toBe(null);
    expect(pastedWebAddress('example.org', ORIGIN)).toBe(null);
  });
});

describe('WebAddressPaste', () => {
  it('writes the address at once and its title once it arrives', async () => {
    const title = deferred();
    const instance = createEditor(title.lookup);
    expect(paste(instance, ADDRESS)).toBe(true);
    expect(links(instance)).toEqual([{ text: ADDRESS, href: ADDRESS }]);
    await title.answer('Ein Artikel');
    expect(links(instance)).toEqual([{ text: 'Ein Artikel', href: ADDRESS }]);
    expect(instance.state.doc.textContent).toBe('Siehe Ein Artikel');
  });

  it('keeps the address when there is no title', async () => {
    const title = deferred();
    const instance = createEditor(title.lookup);
    paste(instance, ADDRESS);
    await title.answer(null);
    expect(links(instance)).toEqual([{ text: ADDRESS, href: ADDRESS }]);
  });

  it('keeps what somebody changed in the meantime', async () => {
    const title = deferred();
    const instance = createEditor(title.lookup);
    paste(instance, ADDRESS);
    // Typing inside the address before the title came.
    instance.commands.insertContentAt(10, 'x');
    await title.answer('Ein Artikel');
    expect(instance.state.doc.textContent).not.toContain('Ein Artikel');
  });

  it('follows text typed in front of the link', async () => {
    const title = deferred();
    const instance = createEditor(title.lookup);
    paste(instance, ADDRESS);
    instance.commands.insertContentAt(1, 'Bitte ');
    await title.answer('Ein Artikel');
    expect(instance.state.doc.textContent).toBe('Bitte Siehe Ein Artikel');
  });

  it('leaves a paste onto selected text and an address of this deployment alone', () => {
    const instance = createEditor(() => Promise.resolve('nie'));
    expect(paste(instance, `${ORIGIN}/geteilt/abc`)).toBe(false);
    instance.commands.setTextSelection({ from: 1, to: 6 });
    expect(paste(instance, ADDRESS)).toBe(false);
  });
});
