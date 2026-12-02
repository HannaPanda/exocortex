import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { codeBlocksOf, sameBlocks } from './code-highlight';

/**
 * How a code block shows its line numbers (issue #321): never, while the
 * pointer rests on it, or always. The account's preference in the browser;
 * the same three words as `CODE_LINE_NUMBER_MODES` in the contracts, spelled
 * out here because this package does not depend on them.
 */
export type CodeLineNumberMode = 'off' | 'hover' | 'always';

interface CodeLineNumbersState {
  mode: CodeLineNumberMode;
  /** The code blocks the decorations were built from, in document order. */
  blocks: readonly ProseMirrorNode[];
  decorations: DecorationSet;
}

export const codeLineNumbersKey = new PluginKey<CodeLineNumbersState>('codeLineNumbers');

/**
 * Where each line of `text` starts, in characters from its beginning. A line
 * is what a `\n` ends, so a text ending in one has an empty last line, which
 * the editor shows and the reader can type on.
 */
export function codeLineStarts(text: string): number[] {
  const starts = [0];
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

/** Hands the reader's setting to a running editor, without rebuilding it. */
export function setCodeLineNumbers(view: EditorView, mode: CodeLineNumberMode): void {
  if (codeLineNumbersKey.getState(view.state)?.mode === mode) return;
  view.dispatch(view.state.tr.setMeta(codeLineNumbersKey, mode));
}

function numberWidget(line: number): HTMLElement {
  const element = document.createElement('span');
  element.className = 'exocortex-code-line-number';
  // The figure is drawn by CSS from this attribute, so the element holds no
  // text at all: not even a selection the browser makes on its own, outside
  // ProseMirror's clipboard handling, can pick a number up.
  element.dataset.line = String(line);
  element.contentEditable = 'false';
  element.setAttribute('aria-hidden', 'true');
  return element;
}

/**
 * Pale line numbers in the left margin of every code block (issue #321).
 *
 * A number is a widget decoration at the start of its line: never part of
 * the document, so it is not copied (ProseMirror serialises the document's
 * slice, not the screen), not exported and not stored in the Yjs state. Being
 * at the start of the line rather than in a column of its own, it stands at
 * the first row of a line that wraps and at no other. The element takes no
 * room in the line (it is positioned into the block's left padding by CSS),
 * so the text does not move when a number appears.
 *
 * The block itself carries how many digits its last number has
 * (`--code-line-digits`), which is how wide the margin has to be.
 *
 * Like the highlighting beside it (`code-highlight.ts`), the decorations are
 * rebuilt only when a code block itself changed, and the starts of an
 * unchanged block come from a cache keyed by its node. `off` builds nothing.
 */
export function codeLineNumbersPlugin(options: { name: string }): Plugin<CodeLineNumbersState> {
  const cache = new WeakMap<ProseMirrorNode, readonly number[]>();

  const startsOf = (node: ProseMirrorNode): readonly number[] => {
    const cached = cache.get(node);
    if (cached !== undefined) return cached;
    const starts = codeLineStarts(node.textContent);
    cache.set(node, starts);
    return starts;
  };

  const build = (
    doc: ProseMirrorNode,
    mode: CodeLineNumberMode,
    blocks = codeBlocksOf(doc, options.name),
  ): CodeLineNumbersState => {
    if (mode === 'off') {
      return { mode, blocks: [], decorations: DecorationSet.empty };
    }
    const decorations: Decoration[] = [];
    for (const { node, pos } of blocks) {
      const starts = startsOf(node);
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          style: `--code-line-digits: ${String(starts.length).length}`,
        }),
      );
      starts.forEach((offset, index) => {
        const line = index + 1;
        decorations.push(
          Decoration.widget(pos + 1 + offset, () => numberWidget(line), {
            // Drawn before the caret standing at the line's start.
            side: -1,
            key: `code-line-${line}`,
            ignoreSelection: true,
            marks: [],
          }),
        );
      });
    }
    return {
      mode,
      blocks: blocks.map((entry) => entry.node),
      decorations: DecorationSet.create(doc, decorations),
    };
  };

  return new Plugin<CodeLineNumbersState>({
    key: codeLineNumbersKey,
    state: {
      init: (_, { doc }) => build(doc, 'hover'),
      apply: (transaction, previous) => {
        const mode = transaction.getMeta(codeLineNumbersKey) as CodeLineNumberMode | undefined;
        if (mode !== undefined && mode !== previous.mode) return build(transaction.doc, mode);
        if (!transaction.docChanged || previous.mode === 'off') return previous;
        const blocks = codeBlocksOf(transaction.doc, options.name);
        if (sameBlocks(previous.blocks, blocks)) {
          return {
            ...previous,
            decorations: previous.decorations.map(transaction.mapping, transaction.doc),
          };
        }
        return build(transaction.doc, previous.mode, blocks);
      },
    },
    props: {
      decorations: (state) => codeLineNumbersKey.getState(state)?.decorations,
      // The mode is read by the stylesheet: `hover` keeps the numbers hidden
      // until the pointer rests on the block, `always` shows them.
      attributes: (state: EditorState): Record<string, string> => {
        const mode = codeLineNumbersKey.getState(state)?.mode;
        return mode === undefined ? {} : { 'data-code-line-numbers': mode };
      },
    },
  });
}
