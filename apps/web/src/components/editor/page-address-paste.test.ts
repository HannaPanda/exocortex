// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';

import { parseDocumentAddress } from '@exocortex/contracts';
import { buildEditorExtensions } from '@exocortex/editor';

import { linkForPastedAddress, PageAddressPaste, type PastedPage } from './page-address-paste';

/**
 * Issue #276: an address of this deployment pasted into a page becomes a page
 * reference. Which link an address becomes is decided by a pure function; the
 * plugin around it is driven here with a synthetic paste, and the real
 * clipboard is proven in the browser (`e2e/tests/page-link-copy.spec.ts`).
 */

const ORIGIN = 'https://exocortex.app';
const WS = 'wsaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_WS = 'wsbbbbbbbbbbbbbbbbbbbbbb';
const HERE = 'docheredocheredochere000';
const TARGET = 'doctargetdoctargetdoct00';

function page(overrides: Partial<PastedPage> = {}): PastedPage {
  return { id: TARGET, workspaceId: WS, title: 'Projektplan', type: 'PAGE', ...overrides };
}

function link(address: string, target: PastedPage = page()) {
  const parsed = parseDocumentAddress(address, ORIGIN);
  if (parsed === null) throw new Error(`not an address: ${address}`);
  return linkForPastedAddress({
    address: parsed,
    page: target,
    workspaceId: WS,
    documentId: HERE,
    untitled: 'Unbenannte Seite',
  });
}

describe('linkForPastedAddress', () => {
  it('makes a page of this workspace a reference carrying its identity', () => {
    expect(link(`${ORIGIN}/arbeitsbereich/${WS}/seite/${TARGET}`)).toEqual({
      text: 'Projektplan',
      href: 'wiki:Projektplan',
      documentId: TARGET,
    });
  });

  it('does the same for the shared address of a page of this workspace', () => {
    expect(link(`${ORIGIN}/geteilt/${TARGET}`).documentId).toBe(TARGET);
  });

  it('names an untitled page by the untitled words', () => {
    expect(link(`/geteilt/${TARGET}`, page({ title: '  ' })).text).toBe('Unbenannte Seite');
  });

  it('keeps a section link an address, with the page title as its words', () => {
    expect(link(`${ORIGIN}/geteilt/${TARGET}#abcd1234ef`)).toEqual({
      text: 'Projektplan',
      href: `/arbeitsbereich/${WS}/seite/${TARGET}#abcd1234ef`,
      documentId: null,
    });
  });

  it('writes a section of this very page as an anchor', () => {
    expect(
      link(`${ORIGIN}/arbeitsbereich/${WS}/seite/${HERE}#abcd1234ef`, page({ id: HERE })).href,
    ).toBe('#abcd1234ef');
  });

  it('keeps a page of another workspace at the door it came through', () => {
    const target = page({ workspaceId: OTHER_WS });
    expect(link(`${ORIGIN}/geteilt/${TARGET}`, target).href).toBe(`/geteilt/${TARGET}`);
    expect(link(`${ORIGIN}/arbeitsbereich/${OTHER_WS}/seite/${TARGET}`, target).href).toBe(
      `/arbeitsbereich/${OTHER_WS}/seite/${TARGET}`,
    );
  });
});

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function createEditor(lookup: (id: string) => Promise<PastedPage | null>): Editor {
  editor = new Editor({
    extensions: buildEditorExtensions({
      additionalExtensions: [
        PageAddressPaste.configure({
          workspaceId: WS,
          documentId: HERE,
          origin: () => ORIGIN,
          lookup,
          untitled: 'Unbenannte Seite',
        }),
      ],
    }),
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }] }],
    },
  });
  return editor;
}

/** Hands `text` to the paste handlers as the clipboard would. */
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

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

interface LinkedText {
  text: string;
  href: unknown;
  documentId: unknown;
}

function linkedText(instance: Editor): LinkedText[] {
  const found: LinkedText[] = [];
  instance.state.doc.descendants((node) => {
    const mark = node.marks.find((candidate) => candidate.type.name === 'link');
    if (node.isText && mark !== undefined) {
      found.push({
        text: node.text ?? '',
        href: mark.attrs.href,
        documentId: mark.attrs.documentId,
      });
    }
  });
  return found;
}

describe('PageAddressPaste', () => {
  it('writes the pasted address as a reference to the page', async () => {
    const instance = createEditor(() => Promise.resolve(page()));
    instance.commands.setTextSelection(instance.state.doc.content.size - 1);
    expect(paste(instance, `${ORIGIN}/arbeitsbereich/${WS}/seite/${TARGET}`)).toBe(true);
    await settled();
    expect(instance.getText()).toBe('Siehe Projektplan');
    expect(linkedText(instance)).toEqual([
      { text: 'Projektplan', href: 'wiki:Projektplan', documentId: TARGET },
    ]);
  });

  it('turns selected words into the reference and keeps them', async () => {
    const instance = createEditor(() => Promise.resolve(page()));
    instance.commands.setTextSelection({ from: 1, to: 6 });
    paste(instance, `${ORIGIN}/geteilt/${TARGET}`);
    await settled();
    expect(instance.getText()).toBe('Siehe ');
    expect(linkedText(instance)).toEqual([
      { text: 'Siehe', href: 'wiki:Projektplan', documentId: TARGET },
    ]);
  });

  it('leaves a page the reader cannot open an address, and says nothing about it', async () => {
    const instance = createEditor(() => Promise.reject(new Error('404')));
    instance.commands.setTextSelection(instance.state.doc.content.size - 1);
    const address = `${ORIGIN}/geteilt/${TARGET}`;
    paste(instance, address);
    await settled();
    expect(linkedText(instance)).toEqual([{ text: address, href: address, documentId: null }]);
  });

  it('keeps its place when text is typed before it while the page is looked up', async () => {
    let answer: (value: PastedPage) => void = () => undefined;
    const instance = createEditor(
      () =>
        new Promise<PastedPage>((resolve) => {
          answer = resolve;
        }),
    );
    instance.commands.setTextSelection(instance.state.doc.content.size - 1);
    paste(instance, `${ORIGIN}/geteilt/${TARGET}`);
    instance.commands.insertContentAt(1, 'Vorher: ');
    answer(page());
    await settled();
    expect(instance.getText()).toBe('Vorher: Siehe Projektplan');
  });

  it('lets every other paste through', () => {
    const instance = createEditor(() => Promise.resolve(page()));
    expect(paste(instance, 'https://example.org/geteilt/' + TARGET)).toBe(false);
    expect(paste(instance, 'Text mit /geteilt/' + TARGET)).toBe(false);
  });

  it('does not touch a paste into code', () => {
    const instance = createEditor(() => Promise.resolve(page()));
    instance.commands.setContent('<pre><code>x</code></pre>');
    instance.commands.setTextSelection(2);
    expect(paste(instance, `${ORIGIN}/geteilt/${TARGET}`)).toBe(false);
  });
});
