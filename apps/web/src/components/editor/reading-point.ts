import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';

/**
 * Keeps the reader's place when the page changes its width (issue #344).
 *
 * Switching a page from "Schmal" to "Breit" rewraps every paragraph, and the
 * page gets hundreds of lines shorter or longer while the scroll position
 * stays a number of pixels from the top: the text the reader was looking at
 * moves away, and from the end of the page they stand somewhere else
 * entirely. The browser's own scroll anchoring does not help here, because a
 * change of width on the anchor's ancestors is exactly what suppresses it.
 *
 * So the place is remembered as something the text still has after the
 * rewrap, and put back when the editor's width has changed (a page width, a
 * pinned outline, a resized window or side bar):
 *
 * - at the end of the page, it stays at the end;
 * - where the caret is in view, the caret stays at the same height on the
 *   screen, whether or not the editor still has the focus (the palette and the
 *   properties dialog take it while the width is chosen);
 * - otherwise the block at the top edge stays there, at the same share of its
 *   own height, so a long paragraph half scrolled past stays half past.
 *
 * The place is taken while the page is still: after a scroll and after a
 * transaction. Never between a change of width and the resize report about
 * it: a transaction arrives with the new page width (the document's update
 * re-renders the page), and a frame measuring then would already see the
 * rewrapped text and keep that as the place. So a place is only taken in the
 * width the observer last reported, and the observer puts it back.
 */
export const readingPointKey = new PluginKey('readingPoint');

/** How near the end of the scroll range still counts as "at the end". */
const END_SLACK_PX = 2;

export type ReadingPoint =
  | { kind: 'end' }
  | { kind: 'caret'; offset: number }
  | { kind: 'block'; index: number; fraction: number };

export interface Span {
  top: number;
  bottom: number;
}

export interface ReadingPointInput {
  /** The scroll container's `scrollTop`. */
  scrollTop: number;
  /** How far the scroll container could still scroll down. */
  below: number;
  /** The visible part of the scroll container, in client pixels. */
  viewport: Span;
  /** The caret's box, in client pixels, or `null` when it has none. */
  caret: Span | null;
  /**
   * The first top-level block still reaching into the visible part, with its
   * index among the editor's children, or `null` when there is none.
   */
  topBlock: { index: number; span: Span } | null;
}

/**
 * What the reader is looking at, or `null` at the very top of the page,
 * where a rewrap moves nothing that is in view.
 */
export function readingPointOf(input: ReadingPointInput): ReadingPoint | null {
  const { scrollTop, below, viewport, caret, topBlock } = input;
  if (scrollTop <= 0) return null;
  if (below <= END_SLACK_PX) return { kind: 'end' };
  if (caret !== null && caret.top >= viewport.top && caret.bottom <= viewport.bottom) {
    return { kind: 'caret', offset: caret.top - viewport.top };
  }
  if (topBlock === null) return null;
  const { index, span } = topBlock;
  const height = span.bottom - span.top;
  const fraction = height > 0 ? Math.min(1, Math.max(0, (viewport.top - span.top) / height)) : 0;
  return { kind: 'block', index, fraction };
}

/**
 * How far to scroll so the remembered place stands where it stood: the caret
 * at its old height, a block's remembered share at the top edge. `null` for
 * the end, which is scrolled to rather than by, and for a place the page no
 * longer has.
 */
export function readingPointShift(
  point: ReadingPoint,
  now: { viewport: Span; caret: Span | null; block: (index: number) => Span | null },
): number | null {
  if (point.kind === 'end') return null;
  if (point.kind === 'caret') {
    return now.caret === null ? null : now.caret.top - now.viewport.top - point.offset;
  }
  const block = now.block(point.index);
  if (block === null) return null;
  return block.top + point.fraction * (block.bottom - block.top) - now.viewport.top;
}

class ReadingPointView {
  private scroller: HTMLElement | null = null;
  private point: ReadingPoint | null = null;
  /** The editor's width when `point` was taken. */
  private width = 0;
  /** The editor's width as the resize observer last reported it. */
  private observed = 0;
  private frame: number | null = null;
  private readonly resize: ResizeObserver | null;

  constructor(private readonly view: EditorView) {
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.onResize);
    this.resize?.observe(view.dom);
    this.schedule();
  }

  update(): void {
    this.schedule();
  }

  destroy(): void {
    this.resize?.disconnect();
    this.scroller?.removeEventListener('scroll', this.schedule);
    this.scroller = null;
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
  }

  /** The page's scroll container, found again whenever the editor moved. */
  private attach(): HTMLElement | null {
    const scroller = this.view.dom.closest<HTMLElement>('.exocortex-page-scroll');
    if (scroller === this.scroller) return scroller;
    this.scroller?.removeEventListener('scroll', this.schedule);
    scroller?.addEventListener('scroll', this.schedule, { passive: true });
    this.scroller = scroller;
    return scroller;
  }

  private readonly schedule = (): void => {
    if (this.frame === null) this.frame = window.requestAnimationFrame(this.take);
  };

  private readonly take = (): void => {
    this.frame = null;
    if (this.view.isDestroyed) return;
    const scroller = this.attach();
    if (scroller === null) return;
    const width = this.view.dom.clientWidth;
    // A change of width the observer has not reported yet: keep the place
    // from before it, the observer is about to put it back.
    if (width !== this.observed) return;
    const viewport = this.viewport(scroller);
    this.point = readingPointOf({
      scrollTop: scroller.scrollTop,
      below: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      viewport,
      caret: this.caret(),
      topBlock: this.topBlock(viewport),
    });
    this.width = width;
  };

  private readonly onResize = (): void => {
    if (this.view.isDestroyed) return;
    const scroller = this.attach();
    const width = this.view.dom.clientWidth;
    this.observed = width;
    const { point } = this;
    if (scroller === null || point === null || width === this.width || this.width === 0) {
      this.schedule();
      return;
    }
    if (point.kind === 'end') {
      scroller.scrollTop = scroller.scrollHeight;
    } else {
      const shift = readingPointShift(point, {
        viewport: this.viewport(scroller),
        caret: this.caret(),
        block: (index) => this.block(index),
      });
      if (shift !== null && Math.abs(shift) >= 1) scroller.scrollTop += shift;
    }
    // The place is the same; it is only measured anew in the new width.
    this.schedule();
  };

  private viewport(scroller: HTMLElement): Span {
    const rect = scroller.getBoundingClientRect();
    return { top: rect.top, bottom: rect.top + scroller.clientHeight };
  }

  private caret(): Span | null {
    try {
      const coords = this.view.coordsAtPos(this.view.state.selection.head);
      return { top: coords.top, bottom: coords.bottom };
    } catch {
      return null;
    }
  }

  /**
   * Walked from the top and stopped at the first hit, so a scroll frame
   * measures the blocks above the screen and not the whole page. A block
   * that is not laid out (inside a collapsed section) is passed over.
   */
  private topBlock(viewport: Span): { index: number; span: Span } | null {
    const { children } = this.view.dom;
    for (let index = 0; index < children.length; index += 1) {
      const span = this.block(index);
      if (span !== null && span.bottom > viewport.top) return { index, span };
    }
    return null;
  }

  private block(index: number): Span | null {
    const child = this.view.dom.children.item(index);
    if (child === null) return null;
    const rect = child.getBoundingClientRect();
    if (rect.height === 0) return null;
    return { top: rect.top, bottom: rect.bottom };
  }
}

export const ReadingPointKeeper = Extension.create({
  name: 'readingPoint',

  addProseMirrorPlugins() {
    return [new Plugin({ key: readingPointKey, view: (view) => new ReadingPointView(view) })];
  },
});
