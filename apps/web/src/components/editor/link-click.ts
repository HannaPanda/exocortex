import { type Mark as PmMark, type Node as PmNode } from '@tiptap/pm/model';
import { type EditorView } from '@tiptap/pm/view';
import type * as React from 'react';

import { type LinkTarget, parseLinkHref } from '@exocortex/editor';

import { type FollowLink } from './follow-link-context';

/**
 * Puts the identity a `[[Titel]]` mark carries back onto the parsed target.
 *
 * `parseLinkHref` only ever sees the address, and a wiki address is a title
 * (issue #24 keeps it that way: an exported file contains no internal ids).
 * The identity lives next to it, in the mark's `documentId` attribute — or, on
 * the paths that have no mark to read (middle click arrives as a DOM event, and
 * a read-only page is rendered HTML), in the anchor's `data-document-id`.
 */
function withLinkIdentity(
  target: LinkTarget,
  mark: PmMark | undefined,
  anchor: HTMLAnchorElement | null,
): LinkTarget {
  if (target.kind !== 'wiki') return target;
  const fromMark = mark?.attrs.documentId;
  const documentId =
    typeof fromMark === 'string' && fromMark.length > 0
      ? fromMark
      : (anchor?.getAttribute('data-document-id') ?? null);
  return documentId === null || documentId.length === 0 ? target : { ...target, documentId };
}

/**
 * How a click on a link in the page's editor is followed: moved out of
 * `collaborative-editor.tsx` (issue #293), which it had outgrown.
 */

/**
 * The kind of pointer that last went down on an editor: a click arrives as a
 * plain mouse event even from a finger, so the `pointerdown` before it says
 * which it was.
 */
const lastPointerType = new WeakMap<Element, string>();

/** Wired into `handleDOMEvents.pointerdown`; never handles the event. */
export function notePointerType(view: EditorView, event: PointerEvent): boolean {
  lastPointerType.set(view.dom, event.pointerType);
  return false;
}

/**
 * Decides whether a click follows a link, and if so, does it.
 *
 * Wired into `editorProps.handleClickOn` (mouse), `handleDOMEvents.click` with
 * `event.detail === 0` (keyboard-activated click) and `handleDOMEvents.auxclick`
 * (middle click, which never produces a `click` event and therefore never
 * reaches `handleClickOn`). See the docstring on `EditorSurface` for why this
 * has to be a plain module function rather than something that closes over
 * component state: `useEditor`'s dependency array must not grow.
 */
function ignoresClick(
  view: EditorView,
  event: MouseEvent,
  anchor: HTMLAnchorElement | null,
): boolean {
  // Left and middle button only: the right button belongs to the context menu,
  // where "Link in neuem Tab öffnen" is the browser's own affair.
  if (event.button !== 0 && event.button !== 1) return true;
  // Alt holds the link still: the caret is meant to land next to it instead.
  if (event.altKey && view.editable) return true;
  // A finger has no hover and no Alt: a plain tap on a link in a page being
  // written places the caret in it, and the link's menu there has "Öffnen"
  // (issue #293). A keyboard-activated click (`detail === 0`) still follows.
  if (
    view.editable &&
    event.detail !== 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    lastPointerType.get(view.dom) === 'touch'
  ) {
    return true;
  }

  const element = event.target instanceof HTMLElement ? event.target : null;
  // The page-link block brings its own click handling (a node view).
  if (element?.closest('[data-page-link]') != null) return true;
  return anchor !== null && !view.dom.contains(anchor);
}

/**
 * Whether this click means "somewhere else", the way it does on every other
 * anchor in the browser: middle click or Strg-/Cmd-click. The anchor's own
 * `target` is not asked: an address that leaves eXocortex always gets a new
 * tab in `useLinkNavigation`, and one of this installation stays here even
 * when it is written out in full and so rendered with `_blank` (issue #381).
 */
function opensInNewTab(event: MouseEvent): boolean {
  return event.button === 1 || event.ctrlKey || event.metaKey;
}

export function followFromEvent(
  view: EditorView,
  node: PmNode | null,
  event: MouseEvent,
  ref: React.RefObject<FollowLink | null>,
): boolean {
  const element = event.target instanceof HTMLElement ? event.target : null;
  const anchor = element?.closest('a') ?? null;
  if (ignoresClick(view, event, anchor)) return false;

  // Prefers the mark on the clicked text node, falling back to the DOM anchor
  // (table of contents, breadcrumb and media blocks render their own anchors
  // without a `link` mark).
  const mark = node?.marks.find((candidate) => candidate.type.name === 'link');
  const markHref = mark?.attrs.href;
  const href = typeof markHref === 'string' ? markHref : (anchor?.getAttribute('href') ?? null);

  const target = parseLinkHref(href);
  if (target.kind === 'unknown') return false;

  event.preventDefault();
  ref.current?.(withLinkIdentity(target, mark, anchor), {
    download: anchor?.hasAttribute('download') === true,
    newTab: opensInNewTab(event),
  });
  return true;
}
