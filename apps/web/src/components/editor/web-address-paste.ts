import { Extension } from '@tiptap/core';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';
import { yUndoPluginKey } from '@tiptap/y-tiptap';

/**
 * A pasted web address shows its page's title (issue #322).
 *
 * The address is written at once, exactly as before: linked, its own words.
 * The title is asked for afterwards (the API reads it through the address
 * guard, never the browser), and when it arrives and the link still stands
 * as pasted, its words become the title. That is a second, separate step in
 * the history, so `Strg + Z` takes the title back and leaves the bare
 * address, which is the "keep it as a URL" choice without a menu in the way.
 * No title, a refused or slow address, or a link somebody already changed:
 * the address stays.
 *
 * Only for a single address pasted onto nothing selected. Text selected
 * before the paste keeps its words (the link extension makes it the link),
 * and an address of this deployment is `PageAddressPaste`'s (issue #276).
 */

/** The address a paste consists of, if it is exactly one web address. */
export function pastedWebAddress(text: string, ownOrigin: string): string | null {
  const candidate = text.trim();
  if (candidate.length === 0 || candidate.length > 2_000 || /\s/.test(candidate)) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname.length === 0 || url.origin === ownOrigin) return null;
  return candidate;
}

interface PendingTitle {
  id: number;
  from: number;
  to: number;
  address: string;
  /** The stretch was replaced or cut into since the paste. */
  touched: boolean;
}

interface PendingState {
  pending: readonly PendingTitle[];
}

type PendingMeta = { add: PendingTitle } | { remove: number };

export const webAddressPasteKey = new PluginKey<PendingState>('webAddressPaste');

export interface WebAddressPasteOptions {
  /** This deployment's origin; its addresses are not this extension's. */
  origin: () => string;
  /** The page's title, or `null` when it has none we may show. Never rejects. */
  lookup: (address: string) => Promise<string | null>;
}

function mapPending(pending: readonly PendingTitle[], tr: Transaction): PendingTitle[] {
  return pending.map((entry) => {
    const from = tr.mapping.mapResult(entry.from, 1);
    const to = tr.mapping.mapResult(entry.to, -1);
    return {
      ...entry,
      from: from.pos,
      to: Math.max(from.pos, to.pos),
      touched: entry.touched || from.deletedAcross || to.deletedAcross,
    };
  });
}

/** Whether a link may be written at the caret: not in code, and where the schema takes the mark. */
function mayLinkHere(state: EditorState): boolean {
  const { $from } = state.selection;
  const link = state.schema.marks.link;
  if (link === undefined) return false;
  if ($from.parent.type.spec.code === true) return false;
  return $from.parent.type.allowsMarkType(link);
}

/**
 * Whether the stretch is still the pasted address, linked to itself, and
 * nothing more: typing into it, re-linking it or changing its words since
 * means somebody decided, and their decision stands.
 */
export function stillAsPasted(state: EditorState, entry: PendingTitle): boolean {
  const linkType = state.schema.marks.link;
  if (linkType === undefined || entry.touched) return false;
  if (entry.to - entry.from !== entry.address.length) return false;
  if (state.doc.textBetween(entry.from, entry.to) !== entry.address) return false;
  let linked = true;
  state.doc.nodesBetween(entry.from, entry.to, (node) => {
    if (!node.isText) return true;
    const mark = linkType.isInSet(node.marks);
    if (mark?.attrs.href !== entry.address) linked = false;
    return false;
  });
  return linked;
}

/**
 * Ends the collaborative history's current step, so the title is a step of
 * its own. Without it a title that arrives within the undo manager's capture
 * window (500 ms) would merge with the paste, and `Strg + Z` would take both.
 */
export function stopUndoCapturing(state: EditorState): void {
  const undo: unknown = yUndoPluginKey.getState(state);
  if (typeof undo !== 'object' || undo === null || !('undoManager' in undo)) return;
  const manager = undo.undoManager;
  if (typeof manager === 'object' && manager !== null && 'stopCapturing' in manager) {
    const stop = manager.stopCapturing;
    if (typeof stop === 'function') stop.call(manager);
  }
}

function settle(view: EditorView, id: number, title: string | null): void {
  const state = view.state;
  const entry = webAddressPasteKey.getState(state)?.pending.find((item) => item.id === id);
  const done = state.tr.setMeta(webAddressPasteKey, { remove: id } satisfies PendingMeta);
  const linkType = state.schema.marks.link;
  if (
    entry === undefined ||
    linkType === undefined ||
    title === null ||
    title === entry.address ||
    !stillAsPasted(state, entry)
  ) {
    view.dispatch(done);
    return;
  }
  const marks = state.doc.resolve(entry.from + 1).marks();
  stopUndoCapturing(state);
  done.replaceWith(entry.from, entry.to, state.schema.text(title, marks));
  view.dispatch(done);
  stopUndoCapturing(view.state);
}

export const WebAddressPaste = Extension.create<WebAddressPasteOptions>({
  name: 'webAddressPaste',
  // After `PageAddressPaste` (1100), which takes this deployment's own
  // addresses, and ahead of the link extension (1000) and its paste rule.
  priority: 1050,

  addOptions() {
    return {
      origin: () => '',
      lookup: () => Promise.resolve(null),
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    let nextId = 0;
    return [
      new Plugin<PendingState>({
        key: webAddressPasteKey,
        state: {
          init: () => ({ pending: [] }),
          apply(tr, value) {
            const meta = tr.getMeta(webAddressPasteKey) as PendingMeta | undefined;
            let pending = tr.docChanged ? mapPending(value.pending, tr) : [...value.pending];
            if (meta !== undefined && 'add' in meta) pending = [...pending, meta.add];
            if (meta !== undefined && 'remove' in meta) {
              pending = pending.filter((entry) => entry.id !== meta.remove);
            }
            return { pending };
          },
        },
        props: {
          handlePaste(view, event) {
            if (!view.editable || !view.state.selection.empty) return false;
            const address = pastedWebAddress(
              event.clipboardData?.getData('text/plain') ?? '',
              options.origin(),
            );
            if (address === null || !mayLinkHere(view.state)) return false;
            const linkType = view.state.schema.marks.link;
            if (linkType === undefined) return false;

            nextId += 1;
            const id = nextId;
            const from = view.state.selection.from;
            const tr = view.state.tr
              .insert(from, view.state.schema.text(address, [linkType.create({ href: address })]))
              // Typing on after the link should not extend it.
              .removeStoredMark(linkType)
              .setMeta(webAddressPasteKey, {
                add: { id, from, to: from + address.length, address, touched: false },
              } satisfies PendingMeta)
              .setMeta('uiEvent', 'paste');
            view.dispatch(tr.scrollIntoView());
            void options
              .lookup(address)
              .catch(() => null)
              .then((title) => {
                if (!view.isDestroyed) settle(view, id, title);
              });
            return true;
          },
        },
      }),
    ];
  },
});
