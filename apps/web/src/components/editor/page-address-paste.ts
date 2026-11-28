import { Extension } from '@tiptap/core';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';

import {
  type DocumentAddress,
  type DocumentType,
  parseDocumentAddress,
} from '@exocortex/contracts';
import { WIKI_LINK_IDENTITY_ATTRIBUTE, WIKI_LINK_SCHEME } from '@exocortex/editor';

import { documentHref } from '@/lib/document-href';

/** What the paste needs to know about the page an address names. */
export interface PastedPage {
  id: string;
  workspaceId: string;
  title: string;
  type: DocumentType;
}

/** The link a pasted address becomes. */
export interface PastedAddressLink {
  /** The words the link is written as: the page's title, unless text was selected. */
  text: string;
  href: string;
  /** The page's identity, for a reference (`wiki:`), so it survives a rename (issue #24). */
  documentId: string | null;
}

/**
 * What a pasted address of this deployment becomes (issue #276).
 *
 * A page of this workspace becomes a page reference, the same `[[Titel]]` the
 * `[[` menu writes: it carries the page's identity, shows up among the
 * target's backlinks and follows a rename. A reference names a page, never a
 * place on it, and resolves within one workspace (ADR-007, `resolveLink`), so
 * the two other cases stay addresses, written as in-app paths with the page's
 * title as their words: a section or block link (`#blockId`), and a page of
 * another workspace or reached through a share. The shared view rewrites the
 * workspace path for its reader (`useDocumentHrefs`, issue #327).
 *
 * Pure, so the decision is tested without an editor.
 */
export function linkForPastedAddress(input: {
  address: DocumentAddress;
  page: PastedPage;
  workspaceId: string;
  documentId: string;
  /** The words for a page without a title. */
  untitled: string;
}): PastedAddressLink {
  const { address, page } = input;
  const title = page.title.trim();
  const text = title.length > 0 ? title : input.untitled;
  const sameWorkspace = page.workspaceId === input.workspaceId;

  if (address.blockId === null && sameWorkspace) {
    return { text, href: `${WIKI_LINK_SCHEME}${text}`, documentId: page.id };
  }
  if (address.blockId !== null && page.id === input.documentId) {
    return { text, href: `#${address.blockId}`, documentId: null };
  }
  // A member's address for a page of this workspace, whichever door was
  // copied; anything else keeps the door it came through.
  const path = sameWorkspace ? documentHref(page.workspaceId, page.id, page.type) : address.path;
  const fragment = address.blockId === null ? '' : `#${address.blockId}`;
  return { text, href: `${path}${fragment}`, documentId: null };
}

/** A paste waiting for its page, and where in the document it belongs. */
interface PendingPaste {
  id: number;
  from: number;
  to: number;
  /** A position that a later change removed; the caret then stands in for it. */
  lost: boolean;
}

interface PendingState {
  pending: readonly PendingPaste[];
}

type PendingMeta = { add: PendingPaste } | { remove: number };

export const pageAddressPasteKey = new PluginKey<PendingState>('pageAddressPaste');

export interface PageAddressPasteOptions {
  workspaceId: string;
  documentId: string;
  /** This deployment's origin; an absolute URL counts only on it. */
  origin: () => string;
  /** The page as the reader may see it, or `null` when they may not (or it is gone). */
  lookup: (documentId: string) => Promise<PastedPage | null>;
  untitled: string;
}

function mapPending(pending: readonly PendingPaste[], tr: Transaction): PendingPaste[] {
  return pending.map((entry) => {
    const from = tr.mapping.mapResult(entry.from, -1);
    const to = tr.mapping.mapResult(entry.to, 1);
    return {
      id: entry.id,
      from: from.pos,
      to: Math.max(from.pos, to.pos),
      // `deletedAcross`, not `deleted`: an insertion right beside the place
      // reports its neighbour token as deleted. Across means the stretch
      // itself was replaced, which is what a collaborator's sync does.
      lost: entry.lost || from.deletedAcross || to.deletedAcross,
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
 * Writes the link where the paste happened.
 *
 * With text selected, the selection keeps its words and becomes the link, as
 * Tiptap does for any URL pasted onto a selection. With nothing selected the
 * link is written with its own words. A page the reader cannot see (or that
 * is gone) is written the way the paste would have been without this plugin:
 * the address itself, linked.
 */
function settle(
  view: EditorView,
  id: number,
  address: string,
  link: PastedAddressLink | null,
): void {
  const state = view.state;
  const entry = pageAddressPasteKey.getState(state)?.pending.find((item) => item.id === id);
  const tr = state.tr.setMeta(pageAddressPasteKey, { remove: id } satisfies PendingMeta);
  const linkType = state.schema.marks.link;
  if (entry === undefined || linkType === undefined) {
    view.dispatch(tr);
    return;
  }
  // A collaborator's change can replace the stretch the paste was waiting
  // in; the caret, which the collaboration layer keeps, is then the place.
  const from = entry.lost ? state.selection.from : entry.from;
  const to = entry.lost ? state.selection.to : entry.to;
  const href = link?.href ?? address;
  const mark = linkType.create({
    href,
    ...(link?.documentId == null ? {} : { [WIKI_LINK_IDENTITY_ATTRIBUTE]: link.documentId }),
  });
  if (from < to) {
    tr.addMark(from, to, mark);
  } else {
    const text = link?.text ?? address;
    tr.insert(from, state.schema.text(text, [mark]));
    // Typing on after the link should not extend it.
    tr.removeStoredMark(linkType);
  }
  view.dispatch(tr.scrollIntoView());
}

/**
 * Pasting an address of this deployment writes a page reference instead of a
 * bare URL (issue #276). The page is looked up as the reader, so a page they
 * cannot see stays an address and its title never reaches the editor.
 */
export const PageAddressPaste = Extension.create<PageAddressPasteOptions>({
  name: 'pageAddressPaste',
  // Ahead of the link extension (1000), whose own paste handler would make a
  // selection a link to the bare address before this one is asked.
  priority: 1100,

  addOptions() {
    return {
      workspaceId: '',
      documentId: '',
      origin: () => '',
      lookup: () => Promise.resolve(null),
      untitled: '',
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    let nextId = 0;
    return [
      new Plugin<PendingState>({
        key: pageAddressPasteKey,
        state: {
          init: () => ({ pending: [] }),
          apply(tr, value) {
            const meta = tr.getMeta(pageAddressPasteKey) as PendingMeta | undefined;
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
            if (!view.editable) return false;
            const text = event.clipboardData?.getData('text/plain').trim() ?? '';
            if (text.length === 0) return false;
            const address = parseDocumentAddress(text, options.origin());
            if (address === null || !mayLinkHere(view.state)) return false;

            nextId += 1;
            const id = nextId;
            const { from, to } = view.state.selection;
            view.dispatch(
              view.state.tr.setMeta(pageAddressPasteKey, {
                add: { id, from, to, lost: false },
              } satisfies PendingMeta),
            );
            void options
              .lookup(address.documentId)
              .then(
                (page) =>
                  page === null
                    ? null
                    : linkForPastedAddress({
                        address,
                        page,
                        workspaceId: options.workspaceId,
                        documentId: options.documentId,
                        untitled: options.untitled,
                      }),
                // Not readable, or not reachable right now: the address stays
                // what was pasted, which is what the reader sees either way.
                () => null,
              )
              .then((link) => {
                if (!view.isDestroyed) settle(view, id, text, link);
              });
            return true;
          },
        },
      }),
    ];
  },
});
