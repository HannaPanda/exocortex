import { Extension } from '@tiptap/core';
import { type EditorState, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';

/**
 * A short line in the left margin beside the block the caret is in (issue
 * #238).
 *
 * On a long page, or one of nested lists and tables, a one-pixel caret is easy
 * to lose. The line answers "where am I writing" from the margin, where the
 * eye can find it without reading.
 *
 * Which block: the innermost text block the caret stands in, so in a list it
 * is the point being written, in a table the cell's paragraph, in a quote or a
 * callout the paragraph inside it. In a code block it is the line the caret
 * is on (issue #338): a long block marked whole would say nothing about where
 * in it the caret is. A line is what a newline ends, the same line its number
 * belongs to (`code-line-numbers.ts`), so a line that wraps is marked over all
 * its rows and the mark's top meets the row its number stands at. Anything that
 * is not a text caret marks nothing: a selected picture or divider already
 * shows its own frame, a selection of table cells tints the cells, and Strg+A
 * over the page is not a place.
 *
 * Where: always the same distance left of the text column, however deep the
 * block is nested, in the space between the heading's disclosure lane and the
 * block handle (`globals.css`). That is a fixed `left`; only `top` and
 * `height` are measured here.
 *
 * How it is drawn: one element in the editor's positioned parent, the way the
 * drop line of a dragged block is (`block-drop.ts`). Not a decoration on the
 * block: a class there would have to make every kind of block a positioned
 * box, and the pseudo-elements a paragraph has are already the line's hint
 * (`line-placeholder.ts`) and a list's markers. The element is absolutely
 * positioned, so it moves no text and changes no width.
 *
 * How tall: as tall as the block by default. A reader who loses the caret in
 * a long paragraph anyway can ask for only the row the caret stands on
 * (issue #370, the account's `activeBlockMarkerSpan`): the caret's own box,
 * widened to the block's line height so a row of a heading is as tall as a
 * row of body text is in its place. It follows the caret as it is drawn: a
 * keystroke that wraps a word onto the next row moves the line with the
 * caret in the same frame, and a narrower window rewraps it through the
 * same `ResizeObserver` the block mode answers. A code block keeps its own
 * rule in both modes: the logical line, over all its rows.
 *
 * When: only while the editor has the focus and the reader is writing, so it
 * disappears with the caret when the focus goes elsewhere and is never there
 * on a page that is only read. A reader can switch it off
 * (`activeBlockMarker`, fed in through `setActiveBlockMarker` with the span).
 *
 * Gone means out of the way, not only transparent (issue #344): a hidden line
 * is parked at the top with no height once its fade is over. An absolutely
 * placed box counts towards the page's scrollable height wherever it stands,
 * and a line left behind at the place its block had before the page became
 * wider kept the scroll area as long as the narrow page had been, so the
 * reader stood in empty space far behind the end, and "Zum Seitenende" led
 * there again. While it is hidden nothing measures it, so its last place
 * goes stale with every rewrap.
 *
 * It steps back for the block handle (issue #363). The handle and the line
 * share the margin left of the text: on a wide page they stand a hair apart,
 * on a phone the handle is pushed into the canvas and lands on the line. So
 * while the handle stands at the caret's block, or at a block around it (a
 * list, a table, the code block whose line is marked), the line fades as it
 * does with the focus. Nothing is lost: the pointer resting on that block
 * already says where the reader is, and the first key pressed hides the
 * handle (the drag-handle plugin does that on `keydown`), so the line is back
 * while the reader writes. A place of its own was the other answer, and there
 * is none: the gutter is all handle on a wide page and gone on a phone.
 * `BlockHandle` reports where its handle stands through `noteMarkerHandle`.
 */
export const activeBlockMarkerKey = new PluginKey<ActiveBlockMarkerState>('activeBlockMarker');

/** What the line runs beside: the whole block, or the caret's row (issue #370). */
export type ActiveBlockMarkerSpan = 'block' | 'line';

interface ActiveBlockMarkerState {
  enabled: boolean;
  span: ActiveBlockMarkerSpan;
}

/** The class the line carries; `globals.css` draws it. */
export const ACTIVE_BLOCK_MARKER_CLASS = 'exocortex-active-block-marker';

/**
 * Where the text block the caret is in starts, or `null` when nothing is to
 * be marked: no text caret, or a caret outside any text block.
 */
export function activeTextblockPos(state: EditorState): number | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;
  const { $head } = selection;
  if ($head.depth === 0 || !$head.parent.isTextblock) return null;
  return $head.before();
}

/**
 * The line of a code block's `text` that `offset` stands in, as the
 * characters it runs over: from the character after the newline before it to
 * the newline that ends it (or the end of the text). A caret right behind a
 * newline is at the start of the next line, the way it is drawn.
 */
export function codeLineAt(text: string, offset: number): { start: number; end: number } {
  const at = Math.max(0, Math.min(offset, text.length));
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const newline = text.indexOf('\n', at);
  return { start, end: newline === -1 ? text.length : newline };
}

export interface MarkerBox {
  top: number;
  height: number;
}

/**
 * The line's box, in the coordinates of the positioned parent it is drawn
 * into: from the block's top to its bottom. `origin` is the parent's own top
 * in client pixels, less its scroll offset. Rounded, so a block that did not
 * move gives the same box and nothing is written.
 */
export function markerBox(block: { top: number; bottom: number }, origin: number): MarkerBox {
  return {
    top: Math.round(block.top - origin),
    height: Math.max(0, Math.round(block.bottom - block.top)),
  };
}

/**
 * A row as the browser reports it for a caret or a character, which is only
 * as tall as the font, widened evenly to the block's `lineHeight` so the mark
 * is as tall as the row is. A line height the browser cannot say (`normal`
 * reads as `NaN`) or one smaller than the box leaves the box as it is.
 */
export function padToLineHeight(
  row: { top: number; bottom: number },
  lineHeight: number,
): { top: number; bottom: number } {
  const pad = Number.isFinite(lineHeight)
    ? Math.max(0, (lineHeight - (row.bottom - row.top)) / 2)
    : 0;
  return { top: row.top - pad, bottom: row.bottom + pad };
}

/**
 * Whether the handle standing at `handle` (the block's start and size) is at
 * the caret's text block or at a block around it, so the line steps back.
 */
export function handleCoversCaret(
  handle: { pos: number; nodeSize: number } | null,
  caretBlockPos: number,
): boolean {
  if (handle === null) return false;
  return caretBlockPos >= handle.pos && caretBlockPos < handle.pos + handle.nodeSize;
}

/**
 * How long a hidden line keeps its place before it is parked: longer than
 * its fade (`--duration-fast`, at most 200 ms), so it fades where it was.
 */
export const PARK_AFTER_MS = 300;

const INITIAL_STATE: ActiveBlockMarkerState = { enabled: true, span: 'block' };

/**
 * Switches the line on or off for this editor, or changes what it runs
 * beside, without rebuilding it. What `change` leaves out stays.
 */
export function setActiveBlockMarker(
  view: EditorView,
  change: Partial<ActiveBlockMarkerState>,
): void {
  if (view.isDestroyed) return;
  const current = activeBlockMarkerKey.getState(view.state) ?? INITIAL_STATE;
  const next = { ...current, ...change };
  if (next.enabled === current.enabled && next.span === current.span) return;
  view.dispatch(view.state.tr.setMeta(activeBlockMarkerKey, next));
}

/** The line's view per editor, so the block handle can reach it. */
const markerViews = new WeakMap<EditorView, ActiveBlockMarkerView>();

/**
 * Where the block handle stands, `null` when it is hidden: the line steps
 * back while the handle is at the caret's block (issue #363). Called by
 * `BlockHandle` whenever its block changes; needs no transaction.
 */
export function noteMarkerHandle(view: EditorView, pos: number | null): void {
  markerViews.get(view)?.setHandle(pos);
}

class ActiveBlockMarkerView {
  private line: HTMLElement | null = null;
  /** Where the block handle stands, or `null` while it is hidden. */
  private handlePos: number | null = null;
  private frame: number | null = null;
  private park: number | null = null;
  private focused: boolean;
  private readonly resize: ResizeObserver | null;

  private readonly onFocus = (): void => {
    this.focused = true;
    this.schedule();
  };

  private readonly onBlur = (): void => {
    this.focused = false;
    this.schedule();
  };

  constructor(private readonly view: EditorView) {
    this.focused = view.hasFocus();
    view.dom.addEventListener('focus', this.onFocus);
    view.dom.addEventListener('blur', this.onBlur);
    // Text that rewraps (a narrower window, a picture above that loaded, a
    // pinned outline taking its column) moves the block without a
    // transaction; the editor's own size changes with it.
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.schedule);
    this.resize?.observe(view.dom);
    markerViews.set(view, this);
    this.schedule();
  }

  setHandle(pos: number | null): void {
    if (this.handlePos === pos) return;
    this.handlePos = pos;
    this.schedule();
  }

  update(): void {
    this.schedule();
  }

  destroy(): void {
    this.view.dom.removeEventListener('focus', this.onFocus);
    this.view.dom.removeEventListener('blur', this.onBlur);
    this.resize?.disconnect();
    if (markerViews.get(this.view) === this) markerViews.delete(this.view);
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.cancelPark();
    this.line?.remove();
    this.line = null;
  }

  /** Measures once per frame at most, after the DOM has caught up. */
  private readonly schedule = (): void => {
    if (this.frame === null) this.frame = window.requestAnimationFrame(this.draw);
  };

  private readonly draw = (): void => {
    this.frame = null;
    const box = this.view.isDestroyed ? null : this.measure();
    if (box === null) {
      this.hide();
      return;
    }
    const line = this.ensureLine();
    if (line === null) return;
    this.cancelPark();
    const top = `${String(box.top)}px`;
    const height = `${String(box.height)}px`;
    if (line.style.top !== top) line.style.top = top;
    if (line.style.height !== height) line.style.height = height;
    line.setAttribute('data-visible', 'true');
  };

  /** Fades the line out where it stands, then parks it out of the page's length. */
  private hide(): void {
    const { line } = this;
    if (line === null || this.park !== null) return;
    if (line.dataset.visible !== 'false') line.setAttribute('data-visible', 'false');
    if (line.style.top === '0px' && line.style.height === '0px') return;
    this.park = window.setTimeout(() => {
      this.park = null;
      if (line.dataset.visible !== 'false') return;
      line.style.top = '0px';
      line.style.height = '0px';
    }, PARK_AFTER_MS);
  }

  private cancelPark(): void {
    if (this.park === null) return;
    window.clearTimeout(this.park);
    this.park = null;
  }

  private measure(): MarkerBox | null {
    const { view } = this;
    if (!view.editable || !this.focused) return null;
    const settings = activeBlockMarkerKey.getState(view.state) ?? INITIAL_STATE;
    if (!settings.enabled) return null;
    const pos = activeTextblockPos(view.state);
    if (pos === null) return null;
    if (handleCoversCaret(this.handleBlock(), pos)) return null;
    const block = view.nodeDOM(pos);
    const parent = view.dom.offsetParent;
    if (!(block instanceof HTMLElement) || !(parent instanceof HTMLElement)) return null;
    const rect = block.getBoundingClientRect();
    // A block that is not laid out (inside a collapsed section) has no place.
    if (rect.height === 0) return null;
    const parentRect = parent.getBoundingClientRect();
    const span =
      view.state.selection.$head.parent.type.spec.code === true
        ? this.codeLine(pos, block)
        : settings.span === 'line'
          ? this.caretRow(block)
          : rect;
    return markerBox(span ?? rect, parentRect.top - parent.scrollTop);
  }

  /** The block the handle stands at, if it is still in the document. */
  private handleBlock(): { pos: number; nodeSize: number } | null {
    const pos = this.handlePos;
    if (pos === null || pos < 0 || pos >= this.view.state.doc.content.size) return null;
    const node = this.view.state.doc.nodeAt(pos);
    return node === null ? null : { pos, nodeSize: node.nodeSize };
  }

  /**
   * The row the caret is drawn on, in client pixels, or `null` when the
   * browser cannot say (then the block as a whole is marked). A selection is
   * a place too: its head, on the side the selection lies, so the row is the
   * one the head was moved to rather than the start of the next.
   */
  private caretRow(block: HTMLElement): { top: number; bottom: number } | null {
    const { view } = this;
    const { head, anchor } = view.state.selection;
    try {
      const caret = view.coordsAtPos(head, head > anchor ? -1 : 1);
      const lineHeight = Number.parseFloat(window.getComputedStyle(block).lineHeight);
      const row = padToLineHeight(caret, lineHeight);
      return row.bottom > row.top ? row : null;
    } catch {
      return null;
    }
  }

  /**
   * The rows of the code line the caret is on, in client pixels, or `null`
   * when the browser cannot say (then the block as a whole is marked). The
   * characters' own boxes are only as tall as the font; each end is widened
   * to the block's line height, so the mark is as tall as the rows are.
   */
  private codeLine(pos: number, block: HTMLElement): { top: number; bottom: number } | null {
    const { view } = this;
    const { $head } = view.state.selection;
    const line = codeLineAt($head.parent.textContent, $head.parentOffset);
    const contentStart = pos + 1;
    try {
      const first = view.coordsAtPos(contentStart + line.start, 1);
      const last = line.end > line.start ? view.coordsAtPos(contentStart + line.end, -1) : first;
      const lineHeight = Number.parseFloat(window.getComputedStyle(block).lineHeight);
      const { top } = padToLineHeight(first, lineHeight);
      const { bottom } = padToLineHeight(last, lineHeight);
      return bottom > top ? { top, bottom } : null;
    } catch {
      return null;
    }
  }

  private ensureLine(): HTMLElement | null {
    const parent = this.view.dom.offsetParent;
    if (!(parent instanceof HTMLElement)) return null;
    if (this.line?.parentElement === parent) return this.line;
    this.line?.remove();
    const line = parent.ownerDocument.createElement('div');
    line.className = ACTIVE_BLOCK_MARKER_CLASS;
    line.setAttribute('aria-hidden', 'true');
    line.dataset.testid = 'active-block-marker';
    line.dataset.visible = 'false';
    parent.appendChild(line);
    this.line = line;
    return line;
  }
}

export const ActiveBlockMarker = Extension.create({
  name: 'activeBlockMarker',

  addProseMirrorPlugins() {
    return [
      new Plugin<ActiveBlockMarkerState>({
        key: activeBlockMarkerKey,
        state: {
          init: () => INITIAL_STATE,
          apply: (tr, value) =>
            (tr.getMeta(activeBlockMarkerKey) as ActiveBlockMarkerState | undefined) ?? value,
        },
        view: (view) => new ActiveBlockMarkerView(view),
      }),
    ];
  },
});
