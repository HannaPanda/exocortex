'use client';

import { getMarkRange } from '@tiptap/core';
import { type EditorState } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';
import { type Editor } from '@tiptap/react';
import * as React from 'react';

import { wikiLinkDocumentId } from '@exocortex/editor';

/** One link in the text: its address, the page it means, and where it stands. */
export interface LinkAt {
  href: string;
  documentId: string | null;
  from: number;
  to: number;
}

/** How long the pointer rests on a link before its menu comes (issue #293). */
export const HOVER_OPEN_MS = 400;
/** How long the menu waits for the pointer on the way from the link to it. */
export const HOVER_CLOSE_MS = 300;

/** The link around `pos`, read from the document rather than from the DOM. */
export function linkAtPosition(state: EditorState, pos: number): LinkAt | null {
  const type = state.schema.marks.link;
  if (type === undefined || pos < 0 || pos > state.doc.content.size) return null;
  const $pos = state.doc.resolve(pos);
  const range = getMarkRange($pos, type);
  if (range === undefined) return null;
  const mark = state.doc.nodeAt(range.from)?.marks.find((candidate) => candidate.type === type);
  const href = mark?.attrs.href;
  if (mark === undefined || typeof href !== 'string' || href.length === 0) return null;
  return { href, documentId: wikiLinkDocumentId(mark.attrs), from: range.from, to: range.to };
}

/** The link the caret stands in, when nothing is selected. */
export function linkAtCaret(state: EditorState): LinkAt | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const link = linkAtPosition(state, selection.from);
  // At the very end of a link the caret is outside it (the mark is not
  // inclusive), but `getMarkRange` would still find the one before it.
  return link !== null && selection.from > link.from && selection.from < link.to ? link : null;
}

/** The link an anchor in the editor's DOM stands for, or `null` for any other anchor. */
function linkAtAnchor(view: EditorView, anchor: HTMLAnchorElement): LinkAt | null {
  // The page-link block and the table of contents draw anchors of their own
  // that are not `link` marks; they keep their own behaviour.
  if (anchor.closest('[data-page-link]') !== null) return null;
  let pos: number;
  try {
    pos = view.posAtDOM(anchor, 0);
  } catch {
    return null;
  }
  return linkAtPosition(view.state, pos);
}

export interface HoveredLink extends LinkAt {
  /** The anchor the menu is placed against. */
  anchor: HTMLAnchorElement;
}

export interface LinkHover {
  hovered: HoveredLink | null;
  close: () => void;
  /** For the menu's popup: the pointer on its way over, or leaving it. */
  keepOpen: () => void;
  leave: () => void;
}

/**
 * The link under a resting mouse pointer (issue #293).
 *
 * Only a mouse hovers: a finger's tap moves the caret into the link, and the
 * caret's own menu (`LinkBubble`) is there for it. Nothing happens while a
 * button is held (a selection is being drawn), and typing, a change to the
 * document or a link the caret's menu already shows close it again, so it is
 * never in the way of writing.
 */
export function useLinkHover(editor: Editor, view: EditorView | null): LinkHover {
  const [hovered, setHovered] = React.useState<HoveredLink | null>(null);
  const openTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = React.useRef<HTMLAnchorElement | null>(null);

  const clearTimers = React.useCallback((): void => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, []);

  const close = React.useCallback((): void => {
    clearTimers();
    pending.current = null;
    setHovered(null);
  }, [clearTimers]);

  const keepOpen = React.useCallback((): void => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);

  const leave = React.useCallback((): void => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    openTimer.current = null;
    pending.current = null;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setHovered(null), HOVER_CLOSE_MS);
  }, []);

  React.useEffect(() => {
    if (view === null) return undefined;
    const dom = view.dom;

    const move = (event: PointerEvent): void => {
      if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
      const element = event.target instanceof Element ? event.target : null;
      const anchor = element?.closest('a') ?? null;
      if (anchor === null || !dom.contains(anchor)) {
        if (pending.current !== null || openTimer.current !== null) {
          if (openTimer.current !== null) clearTimeout(openTimer.current);
          openTimer.current = null;
          pending.current = null;
        }
        return;
      }
      keepOpen();
      if (anchor === pending.current) return;
      pending.current = anchor;
      if (openTimer.current !== null) clearTimeout(openTimer.current);
      openTimer.current = setTimeout(() => {
        openTimer.current = null;
        if (!anchor.isConnected) return;
        const link = linkAtAnchor(view, anchor);
        if (link === null) return;
        // The caret's menu already stands at this link.
        const caret = view.hasFocus() ? linkAtCaret(view.state) : null;
        if (caret !== null && caret.from === link.from) return;
        setHovered({ ...link, anchor });
      }, HOVER_OPEN_MS);
    };

    const out = (event: PointerEvent): void => {
      if (event.pointerType !== 'mouse') return;
      const element = event.target instanceof Element ? event.target : null;
      const from = element?.closest('a') ?? null;
      const next = event.relatedTarget instanceof Element ? event.relatedTarget.closest('a') : null;
      if (from !== null && from !== next) leave();
    };

    const typing = (): void => close();

    dom.addEventListener('pointermove', move);
    dom.addEventListener('pointerout', out);
    dom.addEventListener('keydown', typing);
    editor.on('update', typing);
    return () => {
      dom.removeEventListener('pointermove', move);
      dom.removeEventListener('pointerout', out);
      dom.removeEventListener('keydown', typing);
      editor.off('update', typing);
      clearTimers();
    };
  }, [view, editor, close, keepOpen, leave, clearTimers]);

  return { hovered, close, keepOpen, leave };
}
