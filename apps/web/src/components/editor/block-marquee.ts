import { Extension } from '@tiptap/core';
import { NodeRangeSelection } from '@tiptap/extension-node-range';
import { type Node as PmNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { LIST_ITEM_TYPE_NAMES } from '@exocortex/editor';

/**
 * Selecting blocks with a frame drawn in the margin (issue #270).
 *
 * Pressing the mouse in the empty space beside the text column and dragging
 * draws a frame; every block whose row the frame touches is marked while the
 * pointer moves, and on release those blocks become the editor's block
 * selection: the same `NodeRangeSelection` the drag handle and a mouse drag
 * with `Strg` make. Nothing new acts on it. Delete and Backspace remove it,
 * copying and cutting take the blocks, the handle of a selected block carries
 * all of them, and the selection toolbar converts them, because all of that
 * already works on a block selection.
 *
 * Where it starts: in the page's scroll container, on the editor's own surface
 * or on blank page around it, left or right of the text column and between the
 * top of the first block and the bottom of the last one. A press on a block,
 * on anything that can be clicked (the handle, a heading's disclosure, a link,
 * a field) or on the scroll bar is never taken, and neither is one with a
 * modifier (`Strg` drags its own block range), a double click, or a finger or
 * a pen: on a touch screen the margin is where a page is scrolled.
 *
 * A press in the margin is held back from the browser, because a native drag
 * there would select text across the page instead. A press that is released
 * without moving is then given what it did before: on the editor's surface the
 * caret goes to the line beside it and the editor takes the focus, on the
 * blank page around it the focus leaves whatever had it.
 *
 * Which blocks: the rows are text blocks, pictures and other blocks without
 * text, and tables as a whole; a row is touched when the frame overlaps it
 * vertically, so a frame drawn down the margin takes the lines beside it. The
 * selection runs from the first touched row to the last one at the level they
 * share, as `NodeRangeSelection` resolves any range: two points of one list
 * are two list items, a paragraph and a list point below it are the paragraph
 * and the whole list. A list point is always taken with its sub-points, the
 * way its handle carries it. While dragging, that resolved selection is what
 * is shown, so the marked blocks are the ones that will be selected.
 * `Strg+Umschalt+Pfeil` moves the selected run (`move-block.ts`).
 *
 * Marking changes nothing in the document. The preview is a decoration held in
 * this plugin's state, set by meta transactions that collaboration ignores;
 * only the release sets a selection, which other people see as a cursor.
 */
export const blockMarqueeKey = new PluginKey<BlockMarqueeState>('blockMarquee');

/** A block, from where it starts to where it ends. */
export interface BlockSpan {
  from: number;
  to: number;
}

interface BlockMarqueeState {
  /** The blocks the frame marks right now; empty when no frame is drawn. */
  hits: readonly BlockSpan[];
}

/** The scroll container a page's editor sits in; the gesture lives in it. */
export const BLOCK_MARQUEE_SCROLLER = '.exocortex-page-scroll';
/** The frame's class; `globals.css` draws it. */
export const BLOCK_MARQUEE_CLASS = 'exocortex-block-marquee';
/** Set on the scroll container while a frame is drawn. */
export const BLOCK_MARQUEE_ACTIVE_ATTRIBUTE = 'data-block-marquee';
/** Marks a block the frame touches, beside the selection's own class. */
export const BLOCK_MARQUEE_HIT_ATTRIBUTE = 'data-marquee-hit';
/** The class a block of a block selection carries (`@tiptap/extension-node-range`). */
const SELECTED_RANGE_CLASS = 'ProseMirror-selectednoderange';

/** How far the pointer moves before a press becomes a frame, in pixels. */
const DRAG_THRESHOLD = 4;
/** How close to the scroll container's top or bottom the page scrolls along. */
const SCROLL_EDGE = 48;
/** The fastest the page scrolls along, in pixels per frame. */
const SCROLL_STEP = 20;

/**
 * What a press in the margin must not land on. Bounded by the scroll
 * container, so a page that is itself inside a panel or a dialog still works.
 */
const INTERACTIVE =
  'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="slider"], [role="separator"], [contenteditable="true"], [tabindex]:not([tabindex="-1"]), .exocortex-block-handle';

/** A block the frame can touch, and where it starts. */
export interface MarqueeRow {
  pos: number;
  node: PmNode;
}

/**
 * The rows of a page, in document order: every text block, every block
 * without text of its own (a picture, a divider, a database) and every table
 * as a whole. A container is not a row; its rows are.
 */
export function marqueeRows(doc: PmNode): MarqueeRow[] {
  const rows: MarqueeRow[] = [];
  doc.descendants((node, pos) => {
    if (!node.isBlock) return false;
    if (node.isTextblock || node.isAtom || node.type.spec.tableRole === 'table') {
      rows.push({ pos, node });
      return false;
    }
    return true;
  });
  return rows;
}

/** A vertical stretch of the screen. */
export interface Band {
  top: number;
  bottom: number;
}

/**
 * The first and the last row the frame touches, as indexes into `rows`;
 * `null` when it touches none. A row that is not laid out (`null`, or no
 * height, as inside a closed toggle) is never touched.
 */
export function touchedRowSpan(
  rows: readonly (Band | null)[],
  frame: Band,
): { first: number; last: number } | null {
  let first = -1;
  let last = -1;
  rows.forEach((row, index) => {
    if (row === null || row.bottom - row.top <= 0) return;
    if (row.bottom < frame.top || row.top > frame.bottom) return;
    if (first === -1) first = index;
    last = index;
  });
  return first === -1 ? null : { first, last };
}

/** The blocks a block selection covers. */
export function selectedSpans(selection: Selection): BlockSpan[] {
  if (selection instanceof NodeRangeSelection) {
    return selection.ranges.map((range) => ({ from: range.$from.pos, to: range.$to.pos }));
  }
  if (selection instanceof NodeSelection) return [{ from: selection.from, to: selection.to }];
  return [];
}

/**
 * The block selection from the row `first` to the row `last`. `upward` keeps
 * its anchor at the bottom, where a frame drawn upwards started, so
 * `Shift+Pfeil` grows it from the right end.
 *
 * The positions handed to `NodeRangeSelection` are inside the outer rows
 * where they have an inside (the start of the first one's text, the end of
 * the last one's) and on their edges where they have none. A list point is
 * taken whole, with its sub-points, the way its handle carries it. Should the
 * range ever resolve a single block without text to more than that block,
 * the block is selected as a node instead.
 */
export function marqueeSelection(
  doc: PmNode,
  first: MarqueeRow,
  last: MarqueeRow,
  upward: boolean,
): Selection | null {
  const top = first.node.isAtom ? first.pos : first.pos + 1;
  const bottom = last.pos + last.node.nodeSize - (last.node.isAtom ? 0 : 1);
  const anchor = upward ? bottom : top;
  const head = upward ? top : bottom;
  let selection: NodeRangeSelection | null;
  try {
    selection = pinnedRange(doc, anchor, head);
  } catch {
    return null;
  }
  if (selection === null) return null;
  if (first.pos === last.pos && first.node.isAtom && !coversOnly(selection, first)) {
    if (NodeSelection.isSelectable(first.node)) return NodeSelection.create(doc, first.pos);
  }
  return selection;
}

/**
 * The block range between `anchor` and `head`, a list point taken whole with
 * its sub-points the way its handle carries it, and its level pinned.
 *
 * Pinned, so the range keeps its level when it is mapped through somebody
 * else's change: resolved again from its ends, which stand between blocks, it
 * would climb one level, from two points to their whole list.
 */
function pinnedRange(doc: PmNode, anchor: number, head: number): NodeRangeSelection | null {
  let selection = NodeRangeSelection.create(doc, anchor, head);
  for (;;) {
    const $start = selection.ranges[0]?.$from;
    if ($start === undefined) return null;
    const depth = $start.depth;
    const inPoint =
      depth > 0 &&
      $start.index(depth) === 0 &&
      LIST_ITEM_TYPE_NAMES.has($start.node(depth).type.name);
    if (!inPoint) {
      return selection.depth === depth
        ? selection
        : NodeRangeSelection.create(doc, anchor, head, depth);
    }
    selection = NodeRangeSelection.create(doc, anchor, head, depth - 1);
  }
}

/** True when `selection` covers the block of `row` and nothing else. */
function coversOnly(selection: Selection, row: MarqueeRow): boolean {
  const spans = selectedSpans(selection);
  const only = spans.length === 1 ? spans[0] : undefined;
  return only?.from === row.pos && only.to === row.pos + row.node.nodeSize;
}

function sameSpans(left: readonly BlockSpan[], right: readonly BlockSpan[]): boolean {
  return (
    left.length === right.length &&
    left.every((span, index) => span.from === right[index]?.from && span.to === right[index].to)
  );
}

/** Marks the blocks a frame touches, or clears the marks with `[]`. */
function setHits(view: EditorView, hits: readonly BlockSpan[]): void {
  if (view.isDestroyed) return;
  const current = blockMarqueeKey.getState(view.state)?.hits ?? [];
  if (sameSpans(current, hits)) return;
  view.dispatch(view.state.tr.setMeta(blockMarqueeKey, { hits }));
}

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The primary button, once, with no modifier: `Strg` drags its own range. */
function isPlainPress(event: MouseEvent): boolean {
  if (event.button !== 0 || event.detail > 1) return false;
  return !(event.shiftKey || event.ctrlKey || event.metaKey || event.altKey);
}

/** True when the press is on the scroll container's own scroll bar. */
function onScrollBar(scroller: HTMLElement, event: MouseEvent): boolean {
  const box = scroller.getBoundingClientRect();
  const right = box.left + scroller.clientLeft + scroller.clientWidth;
  const bottom = box.top + scroller.clientTop + scroller.clientHeight;
  return event.clientX >= right || event.clientY >= bottom;
}

/** Where the text column starts and ends: the editor less its gutter. */
function textColumn(view: EditorView): { left: number; right: number } {
  const surface = view.dom.getBoundingClientRect();
  const style = view.dom.ownerDocument.defaultView?.getComputedStyle(view.dom);
  return {
    left: surface.left + px(style?.paddingLeft ?? '0'),
    right: surface.right - px(style?.paddingRight ?? '0'),
  };
}

/**
 * True between the top of the first block and the bottom of the last one.
 * Below the last block a click opens the line after it (issue #257).
 */
function besideBlocks(view: EditorView, y: number): boolean {
  const { doc } = view.state;
  const lastBlock = doc.lastChild;
  if (lastBlock === null) return false;
  const firstDom = view.nodeDOM(0);
  const lastDom = view.nodeDOM(doc.content.size - lastBlock.nodeSize);
  if (!(firstDom instanceof Element) || !(lastDom instanceof Element)) return false;
  return y >= firstDom.getBoundingClientRect().top && y <= lastDom.getBoundingClientRect().bottom;
}

/** A press in the margin, between pressing and releasing. */
interface Gesture {
  scroller: HTMLElement;
  /** The press landed on the editor's own surface, not on the page around it. */
  onCanvas: boolean;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
  x: number;
  y: number;
  drawing: boolean;
  frame: HTMLElement | null;
  /** The selection the frame resolves to now, set on release. */
  selection: Selection | null;
  raf: number | null;
}

class BlockMarqueeView {
  /** The kind of pointer that pressed last; only a mouse draws a frame. */
  private pointerType = 'mouse';
  private gesture: Gesture | null = null;
  private readonly document: Document;

  constructor(private readonly view: EditorView) {
    this.document = view.dom.ownerDocument;
    this.document.addEventListener('pointerdown', this.onPointerDown, true);
    this.document.addEventListener('mousedown', this.onMouseDown, true);
  }

  destroy(): void {
    this.end();
    this.document.removeEventListener('pointerdown', this.onPointerDown, true);
    this.document.removeEventListener('mousedown', this.onMouseDown, true);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.pointerType = event.pointerType;
  };

  /**
   * Takes a press when it lands in the margin of this editor's page. Captured
   * at the document, ahead of ProseMirror and the browser's own selection.
   */
  private readonly onMouseDown = (event: MouseEvent): void => {
    if (this.gesture !== null) return;
    const scroller = this.marginPress(event);
    if (scroller === null) return;
    event.preventDefault();
    this.gesture = {
      scroller,
      onCanvas: event.target === this.view.dom,
      startX: event.clientX,
      startY: event.clientY,
      startScrollLeft: scroller.scrollLeft,
      startScrollTop: scroller.scrollTop,
      x: event.clientX,
      y: event.clientY,
      drawing: false,
      frame: null,
      selection: null,
      raf: null,
    };
    this.document.addEventListener('mousemove', this.onMouseMove, true);
    this.document.addEventListener('mouseup', this.onMouseUp, true);
    this.document.addEventListener('keydown', this.onKeyDown, true);
    this.document.defaultView?.addEventListener('blur', this.onWindowBlur);
    scroller.addEventListener('scroll', this.schedule);
  };

  /** The scroll container, when `event` is a press in this editor's margin. */
  private marginPress(event: MouseEvent): HTMLElement | null {
    const { view } = this;
    if (!view.editable || view.isDestroyed) return null;
    if (!isPlainPress(event) || this.pointerType !== 'mouse') return null;
    const { target } = event;
    if (!(target instanceof Element)) return null;
    const scroller = view.dom.closest<HTMLElement>(BLOCK_MARQUEE_SCROLLER);
    if (scroller === null || !scroller.contains(target)) return null;
    if (target !== view.dom) {
      // On a block, a widget or a node view: that block's own press.
      if (view.dom.contains(target)) return null;
      const control = target.closest(INTERACTIVE);
      if (control !== null && control !== scroller && scroller.contains(control)) return null;
    }
    if (onScrollBar(scroller, event)) return null;
    // Beside the text column, never over it.
    const column = textColumn(view);
    if (event.clientX >= column.left && event.clientX <= column.right) return null;
    return besideBlocks(view, event.clientY) ? scroller : null;
  }

  private readonly onMouseMove = (event: MouseEvent): void => {
    const { gesture } = this;
    if (gesture === null) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (!gesture.drawing) {
      const distance = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
      if (distance < DRAG_THRESHOLD) return;
      gesture.drawing = true;
      gesture.scroller.setAttribute(BLOCK_MARQUEE_ACTIVE_ATTRIBUTE, '');
    }
    event.preventDefault();
    this.schedule();
  };

  private readonly onMouseUp = (event: MouseEvent): void => {
    const { gesture } = this;
    if (gesture === null) return;
    if (!gesture.drawing) {
      this.end();
      this.click(gesture);
      return;
    }
    event.preventDefault();
    this.measure();
    const { selection } = gesture;
    this.end();
    // The release after a frame is not a click on whatever it ended over.
    this.document.addEventListener('click', swallowClick, true);
    this.document.defaultView?.setTimeout(() => {
      this.document.removeEventListener('click', swallowClick, true);
    }, 0);
    if (selection === null || this.view.isDestroyed) return;
    this.view.dispatch(this.view.state.tr.setSelection(selection));
    this.view.focus();
  };

  /** Escape lets go of the frame and leaves the selection as it was. */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || this.gesture === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.end();
  };

  private readonly onWindowBlur = (): void => {
    this.end();
  };

  /**
   * What the press would have done had it not been held back: on the editor's
   * surface the caret goes to the line beside it, as the browser puts it there
   * from a click left of the text; on the page around it the focus leaves.
   */
  private click(gesture: Gesture): void {
    const { view } = this;
    if (view.isDestroyed) return;
    if (!gesture.onCanvas) {
      const active = this.document.activeElement;
      if (active instanceof HTMLElement && active !== this.document.body) active.blur();
      return;
    }
    const column = textColumn(view);
    const left = Math.min(Math.max(gesture.startX, column.left + 1), column.right - 1);
    const found = view.posAtCoords({ left, top: gesture.startY });
    view.focus();
    if (found === null) return;
    const selection = Selection.near(view.state.doc.resolve(found.pos));
    view.dispatch(view.state.tr.setSelection(selection));
  }

  private readonly schedule = (): void => {
    const { gesture } = this;
    if (gesture === null || !gesture.drawing || gesture.raf !== null) return;
    const win = this.document.defaultView;
    if (win === null) return;
    gesture.raf = win.requestAnimationFrame(() => {
      gesture.raf = null;
      if (this.gesture !== gesture) return;
      this.measure();
      this.scrollAlong();
    });
  };

  /** Measures the frame, marks what it touches and draws it. */
  private measure(): void {
    const { gesture, view } = this;
    if (gesture === null || !gesture.drawing || view.isDestroyed) return;
    const { scroller } = gesture;
    // The press stays where it was on the page, however far it has scrolled.
    const startX = gesture.startX - (scroller.scrollLeft - gesture.startScrollLeft);
    const startY = gesture.startY - (scroller.scrollTop - gesture.startScrollTop);
    const left = Math.min(startX, gesture.x);
    const right = Math.max(startX, gesture.x);
    const top = Math.min(startY, gesture.y);
    const bottom = Math.max(startY, gesture.y);

    // The rows are read before the frame is written, so the layout is
    // computed once.
    const { doc } = view.state;
    const rows = marqueeRows(doc);
    const bands = rows.map((row): Band | null => {
      const dom = view.nodeDOM(row.pos);
      if (!(dom instanceof Element)) return null;
      const rect = dom.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    const span = touchedRowSpan(bands, { top, bottom });
    const firstRow = span === null ? undefined : rows[span.first];
    const lastRow = span === null ? undefined : rows[span.last];
    gesture.selection =
      firstRow === undefined || lastRow === undefined
        ? null
        : marqueeSelection(doc, firstRow, lastRow, gesture.y < startY);

    // Placed in whatever box it is positioned against: the scroll container,
    // which as a size container holds its absolutely placed children.
    const frame = this.ensureFrame(gesture);
    const parent = frame.offsetParent instanceof HTMLElement ? frame.offsetParent : scroller;
    const box = parent.getBoundingClientRect();
    const originX = box.left + parent.clientLeft - parent.scrollLeft;
    const originY = box.top + parent.clientTop - parent.scrollTop;
    frame.style.left = `${String(Math.round(left - originX))}px`;
    frame.style.top = `${String(Math.round(top - originY))}px`;
    frame.style.width = `${String(Math.round(right - left))}px`;
    frame.style.height = `${String(Math.round(bottom - top))}px`;
    setHits(view, gesture.selection === null ? [] : selectedSpans(gesture.selection));
  }

  /** Scrolls the page while the pointer is held at its top or bottom edge. */
  private scrollAlong(): void {
    const { gesture } = this;
    if (gesture === null) return;
    const { scroller } = gesture;
    const box = scroller.getBoundingClientRect();
    const fromTop = gesture.y - box.top;
    const fromBottom = box.bottom - gesture.y;
    let step = 0;
    if (fromTop < SCROLL_EDGE)
      step = -Math.ceil(((SCROLL_EDGE - fromTop) / SCROLL_EDGE) * SCROLL_STEP);
    else if (fromBottom < SCROLL_EDGE) {
      step = Math.ceil(((SCROLL_EDGE - fromBottom) / SCROLL_EDGE) * SCROLL_STEP);
    }
    if (step === 0) return;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + Math.max(-SCROLL_STEP, Math.min(SCROLL_STEP, step));
    // The scroll event schedules the next frame; at either end nothing moves
    // and the page stops following.
  }

  private ensureFrame(gesture: Gesture): HTMLElement {
    if (gesture.frame !== null) return gesture.frame;
    const frame = this.document.createElement('div');
    frame.className = BLOCK_MARQUEE_CLASS;
    frame.setAttribute('aria-hidden', 'true');
    frame.dataset.testid = 'block-marquee';
    gesture.scroller.appendChild(frame);
    gesture.frame = frame;
    return frame;
  }

  /** Lets go of the gesture: no frame, no marks, no listeners. */
  private end(): void {
    const { gesture } = this;
    if (gesture === null) return;
    this.gesture = null;
    if (gesture.raf !== null) this.document.defaultView?.cancelAnimationFrame(gesture.raf);
    gesture.frame?.remove();
    gesture.scroller.removeAttribute(BLOCK_MARQUEE_ACTIVE_ATTRIBUTE);
    gesture.scroller.removeEventListener('scroll', this.schedule);
    this.document.removeEventListener('mousemove', this.onMouseMove, true);
    this.document.removeEventListener('mouseup', this.onMouseUp, true);
    this.document.removeEventListener('keydown', this.onKeyDown, true);
    this.document.defaultView?.removeEventListener('blur', this.onWindowBlur);
    setHits(this.view, []);
  }
}

function swallowClick(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function mapSpans(
  spans: readonly BlockSpan[],
  map: (pos: number, assoc: number) => number,
): BlockSpan[] {
  return spans
    .map((span) => ({ from: map(span.from, 1), to: map(span.to, -1) }))
    .filter((span) => span.to > span.from);
}

export const BlockMarquee = Extension.create({
  name: 'blockMarquee',

  addProseMirrorPlugins() {
    return [
      new Plugin<BlockMarqueeState>({
        key: blockMarqueeKey,
        state: {
          init: () => ({ hits: [] }),
          apply: (tr, value) => {
            const meta = tr.getMeta(blockMarqueeKey) as BlockMarqueeState | undefined;
            if (meta !== undefined) return meta;
            if (!tr.docChanged || value.hits.length === 0) return value;
            return { hits: mapSpans(value.hits, (pos, assoc) => tr.mapping.map(pos, assoc)) };
          },
        },
        props: {
          decorations: (state) => {
            const hits = blockMarqueeKey.getState(state)?.hits ?? [];
            if (hits.length === 0) return null;
            const decorations: Decoration[] = [];
            for (const hit of hits) {
              const node = state.doc.nodeAt(hit.from);
              if (node === null || hit.from + node.nodeSize !== hit.to) continue;
              decorations.push(
                Decoration.node(hit.from, hit.to, {
                  class: SELECTED_RANGE_CLASS,
                  [BLOCK_MARQUEE_HIT_ATTRIBUTE]: '',
                }),
              );
            }
            return DecorationSet.create(state.doc, decorations);
          },
        },
        view: (view) => new BlockMarqueeView(view),
      }),
    ];
  },
});
