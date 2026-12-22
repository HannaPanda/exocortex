import { Extension } from '@tiptap/core';
import { type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { BLOCK_ID_ATTRIBUTE, codeBlocksOf } from '@exocortex/editor';

import { isDrawnLanguage } from './use-diagram';

/** One diagram of the page: the element its picture goes into, and its text. */
export interface PlacedDiagram {
  key: string;
  host: HTMLElement;
  language: string;
  source: string;
  sourceShown: boolean;
}

interface DiagramsState {
  blocks: readonly { key: string; node: ProseMirrorNode; pos: number }[];
  /** Diagrams a picture exists for; only those may put their source away. */
  drawn: ReadonlySet<string>;
  /** Sources somebody asked for with the button. */
  opened: ReadonlySet<string>;
  /** The diagram the caret stands in: writing needs to see what is written. */
  caretIn: string | null;
  /** The button put this source away although the caret stands in it. */
  dismissed: string | null;
  placed: readonly PlacedDiagram[];
  decorations: DecorationSet;
}

type DiagramsMeta = { drawn: { key: string; ok: boolean } } | { toggle: string };

const CONTROLS = 'input, [role="switch"], [data-slot="slider"]';

const diagramsKey = new PluginKey<DiagramsState>('diagrams');

function blocksOf(doc: ProseMirrorNode): DiagramsState['blocks'] {
  const seen = new Set<string>();
  return codeBlocksOf(doc, 'codeBlock')
    .filter(({ node }) => isDrawnLanguage(node.attrs.language))
    .map(({ node, pos }, index) => {
      const id: unknown = node.attrs[BLOCK_ID_ATTRIBUTE];
      // A block just made or pasted has no id of its own yet.
      const key = typeof id === 'string' && !seen.has(id) ? id : `diagram-${String(index)}`;
      seen.add(key);
      return { key, node, pos };
    });
}

function caretBlock(state: EditorState, blocks: DiagramsState['blocks']): string | null {
  const { from, to } = state.selection;
  const inside = blocks.find(({ node, pos }) => from > pos && to < pos + node.nodeSize);
  return inside?.key ?? null;
}

function textOf(blocks: DiagramsState['blocks'], key: string | null): string | null {
  return blocks.find((block) => block.key === key)?.node.textContent ?? null;
}

/**
 * Draws the diagrams of a page (issue #424, ADR-149).
 *
 * The document holds a code block and nothing else; the picture is a widget
 * inside that block, and React fills it (`EditorDiagrams`). The block stays
 * where it is on the screen, so its handle, its comments and dragging it work
 * as for every code block. While its picture is shown alone the text is only
 * set to no size (`data-diagram` in `globals.css`): it is still there for the
 * caret, for copying and for a screen reader.
 */
export const DiagramDecorations = Extension.create({
  name: 'exocortexDiagrams',

  addProseMirrorPlugins() {
    const { editor } = this;
    const hosts = new Map<string, HTMLElement>();
    // A page just opened has a selection too, at its start, and nobody put it there.
    let touched = false;
    const hostOf = (key: string): HTMLElement => {
      const known = hosts.get(key);
      if (known !== undefined) return known;
      const host = document.createElement('div');
      host.className = 'exocortex-diagram';
      host.contentEditable = 'false';
      // It is no place for the caret; a figure's controls take their own focus.
      host.addEventListener('mousedown', (event) => {
        const control = event.target instanceof Element ? event.target.closest(CONTROLS) : null;
        if (control === null) event.preventDefault();
      });
      hosts.set(key, host);
      return host;
    };

    const place = (doc: ProseMirrorNode, next: Omit<DiagramsState, 'placed' | 'decorations'>) => {
      const placed: PlacedDiagram[] = [];
      const decorations: Decoration[] = [];
      for (const { key, node, pos } of next.blocks) {
        const caretShows = next.caretIn === key && next.dismissed !== key;
        const sourceShown = !next.drawn.has(key) || next.opened.has(key) || caretShows;
        const host = hostOf(key);
        placed.push({
          key,
          host,
          language: String(node.attrs.language),
          source: node.textContent,
          sourceShown,
        });
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            'data-diagram': sourceShown ? 'source' : 'picture',
          }),
          Decoration.widget(pos + 1, host, {
            side: -2,
            key: `diagram-${key}`,
            ignoreSelection: true,
            stopEvent: () => true,
            marks: [],
          }),
        );
      }
      return { ...next, placed, decorations: DecorationSet.create(doc, decorations) };
    };

    const EMPTY: ReadonlySet<string> = new Set();
    const toggled = (state: DiagramsState, key: string): Partial<DiagramsState> => {
      const shown = state.placed.find((entry) => entry.key === key)?.sourceShown === true;
      const opened = new Set(state.opened);
      if (shown) opened.delete(key);
      else opened.add(key);
      return { opened, dismissed: shown && state.caretIn === key ? key : null };
    };

    const apply = (
      transaction: Transaction,
      previous: DiagramsState,
      state: EditorState,
    ): DiagramsState => {
      const meta = transaction.getMeta(diagramsKey) as DiagramsMeta | undefined;
      const { docChanged, selectionSet } = transaction;
      if (!docChanged && !selectionSet && meta === undefined) return previous;
      const blocks = docChanged ? blocksOf(transaction.doc) : previous.blocks;
      if (blocks.length === 0 && previous.blocks.length === 0) return previous;
      const caretIn =
        touched && (docChanged || selectionSet) && editor.isEditable
          ? caretBlock(state, blocks)
          : previous.caretIn;
      const next = {
        blocks,
        drawn: previous.drawn,
        opened: previous.opened,
        caretIn,
        // Typing into a source brings it back: nobody writes blind.
        dismissed:
          caretIn !== previous.caretIn ||
          textOf(blocks, caretIn) !== textOf(previous.blocks, caretIn)
            ? null
            : previous.dismissed,
      };
      if (meta === undefined) {
        const same = !docChanged && caretIn === previous.caretIn;
        return same ? previous : place(transaction.doc, next);
      }
      if ('toggle' in meta) Object.assign(next, toggled(previous, meta.toggle));
      else {
        const drawn = new Set(previous.drawn);
        if (meta.drawn.ok) drawn.add(meta.drawn.key);
        else drawn.delete(meta.drawn.key);
        next.drawn = drawn;
      }
      return place(transaction.doc, next);
    };

    return [
      new Plugin<DiagramsState>({
        key: diagramsKey,
        state: {
          init: (_, { doc }) =>
            place(doc, {
              blocks: blocksOf(doc),
              drawn: EMPTY,
              opened: EMPTY,
              caretIn: null,
              dismissed: null,
            }),
          apply: (transaction, previous, _, state) => apply(transaction, previous, state),
        },
        props: {
          decorations: (state) => diagramsKey.getState(state)?.decorations,
          handleDOMEvents: {
            focus: () => {
              touched = true;
              return false;
            },
          },
        },
      }),
    ];
  },
});

const NONE: readonly PlacedDiagram[] = [];

export function placedDiagrams(state: EditorState): readonly PlacedDiagram[] {
  return diagramsKey.getState(state)?.placed ?? NONE;
}

/** Says whether a picture of the source as it is now exists. */
export function reportDiagram(view: EditorView, key: string, ok: boolean): void {
  if (diagramsKey.getState(view.state)?.drawn.has(key) === ok) return;
  const meta: DiagramsMeta = { drawn: { key, ok } };
  view.dispatch(view.state.tr.setMeta(diagramsKey, meta));
}

export function toggleDiagramSource(view: EditorView, key: string): void {
  const meta: DiagramsMeta = { toggle: key };
  view.dispatch(view.state.tr.setMeta(diagramsKey, meta));
}
