'use client';

import * as React from 'react';

import { useLatest } from '@/components/palette/contributions';

import {
  type CardColumn,
  type CardSlot,
  type CardStep,
  type ColumnBox,
  edgeSpeed,
  slotAt,
  slotOfCard,
  stepSlot,
} from './board-cards';

/** Marks the board's columns, cards and grips for the hit test. */
export const BOARD_COLUMN_ATTRIBUTE = 'data-board-column';
export const BOARD_CARD_ATTRIBUTE = 'data-board-card';
export const CARD_GRIP_ATTRIBUTE = 'data-card-grip';

/** How far a press travels before it is a drag and no longer a click. */
const DRAG_THRESHOLD = 5;
/** How far outside the board a card can still be let go onto it. */
const BOARD_MARGIN = 48;

const STEPS: Readonly<Record<string, CardStep>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** The card in the hand, and where it would land. */
export interface CardCarry {
  rowId: string;
  by: 'pointer' | 'keyboard';
  /** `null` while the pointer is away from the board: letting go changes nothing. */
  slot: CardSlot | null;
  /** The card's width, for the copy under the pointer. */
  width: number;
}

export type CarryChange = 'grabbed' | 'over' | 'cancelled';

interface CardDragOptions {
  columns: readonly CardColumn[];
  onDrop: (rowId: string, slot: CardSlot) => void;
  /** Told about the keyboard's steps, for the screen reader. */
  onKeyboard: (change: CarryChange, rowId: string, slot: CardSlot) => void;
}

function sameSlot(a: CardSlot | null, b: CardSlot | null): boolean {
  return a?.columnId === b?.columnId && a?.index === b?.index;
}

/** The nearest box around the board, itself included, that scrolls on this axis. */
function scrollerOf(board: HTMLElement, axis: 'x' | 'y'): HTMLElement | null {
  for (let node: HTMLElement | null = board; node !== null; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    const overflow = axis === 'x' ? style.overflowX : style.overflowY;
    const room =
      axis === 'x' ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;
    if (room && (overflow === 'auto' || overflow === 'scroll')) return node;
  }
  return null;
}

function scrollAtEdges(board: HTMLElement, x: number, y: number): void {
  const across = scrollerOf(board, 'x');
  if (across !== null) {
    const box = across.getBoundingClientRect();
    across.scrollLeft += edgeSpeed(
      x,
      Math.max(box.left, 0),
      Math.min(box.right, window.innerWidth),
    );
  }
  const down = scrollerOf(board, 'y');
  if (down !== null) {
    const box = down.getBoundingClientRect();
    down.scrollTop += edgeSpeed(y, Math.max(box.top, 0), Math.min(box.bottom, window.innerHeight));
  }
}

function slotUnder(board: HTMLElement, rowId: string, x: number, y: number): CardSlot | null {
  const around = board.getBoundingClientRect();
  if (
    x < around.left - BOARD_MARGIN ||
    x > around.right + BOARD_MARGIN ||
    y < around.top - BOARD_MARGIN ||
    y > around.bottom + BOARD_MARGIN
  ) {
    return null;
  }
  const boxes = [...board.querySelectorAll<HTMLElement>(`[${BOARD_COLUMN_ATTRIBUTE}]`)].map(
    (column): ColumnBox => {
      const { left, right } = column.getBoundingClientRect();
      const middles = [...column.querySelectorAll<HTMLElement>(`[${BOARD_CARD_ATTRIBUTE}]`)]
        .filter((card) => card.getAttribute(BOARD_CARD_ATTRIBUTE) !== rowId)
        .map((card) => {
          const box = card.getBoundingClientRect();
          return box.top + box.height / 2;
        });
      return { id: column.getAttribute(BOARD_COLUMN_ATTRIBUTE) ?? '', left, right, middles };
    },
  );
  return slotAt(boxes, x, y);
}

/**
 * Whether a press on a card may become a drag. A mouse takes the card
 * anywhere but on its buttons; a finger only by the grip, so that swiping over
 * the cards still scrolls the board. React sends the events of the card's
 * open menu here too, although the menu is not inside it.
 */
function mayDrag(event: React.PointerEvent<HTMLElement>): boolean {
  if (event.button !== 0 || !event.isPrimary) return false;
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  if (target.closest(`[${CARD_GRIP_ATTRIBUTE}]`) !== null) return true;
  return event.pointerType !== 'touch' && target.closest('button, input') === null;
}

/**
 * Carrying a card across a board, by pointer or by keyboard (issue #433).
 *
 * Pointer events rather than the browser's own drag and drop, as in the sort
 * editor, because a finger has to work like a mouse. The card keeps its place
 * in the DOM until it is let go: taking the pressed node out of the document
 * would end a touch, and drop the focus the keyboard needs. What moves is a
 * copy under the pointer and the mark at the place it would land.
 */
export function useCardDrag({ columns, onDrop, onKeyboard }: CardDragOptions) {
  const boardRef = React.useRef<HTMLDivElement>(null);
  const ghostNode = React.useRef<HTMLElement | null>(null);
  const ghostAt = React.useRef({ x: 0, y: 0 });
  const [carry, setCarry] = React.useState<CardCarry | null>(null);
  const endPointer = React.useRef<(() => void) | null>(null);
  const swallowClick = React.useRef(false);
  const refocus = React.useRef<string | null>(null);
  // The handlers of a card read what is current when they run, never what it
  // was when the card was drawn: a card that did not change is not drawn again
  // (issue #447).
  const latest = useLatest({ columns, onDrop, onKeyboard, carry });
  React.useEffect(() => () => endPointer.current?.(), []);

  // A card dropped into another column is a new node there; the keyboard goes
  // on from it.
  React.useLayoutEffect(() => {
    const rowId = refocus.current;
    if (rowId === null) return;
    refocus.current = null;
    gripOf(boardRef.current, rowId)?.focus();
  });

  const placeGhost = (): void => {
    const node = ghostNode.current;
    if (node === null) return;
    node.style.transform = `translate(${ghostAt.current.x}px, ${ghostAt.current.y}px)`;
  };

  const startPointer = (event: React.PointerEvent<HTMLElement>, rowId: string): void => {
    if (endPointer.current !== null || !mayDrag(event)) return;
    const { pointerId } = event;
    const card = event.currentTarget.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const at = { ...start };
    let slot: CardSlot | null = null;
    let frame = 0;
    let dragging = false;

    const follow = (): void => {
      const board = boardRef.current;
      if (board === null) return;
      scrollAtEdges(board, at.x, at.y);
      const next = slotUnder(board, rowId, at.x, at.y);
      if (!sameSlot(next, slot)) {
        slot = next;
        setCarry({ rowId, by: 'pointer', slot, width: card.width });
      }
      frame = window.requestAnimationFrame(follow);
    };
    const onMove = (moved: PointerEvent): void => {
      if (moved.pointerId !== pointerId) return;
      at.x = moved.clientX;
      at.y = moved.clientY;
      ghostAt.current = { x: at.x - start.x + card.left, y: at.y - start.y + card.top };
      if (!dragging) {
        if (Math.hypot(at.x - start.x, at.y - start.y) < DRAG_THRESHOLD) return;
        dragging = true;
        setCarry({ rowId, by: 'pointer', slot: null, width: card.width });
        follow();
      }
      placeGhost();
    };
    const end = (): void => {
      window.cancelAnimationFrame(frame);
      listening.abort();
      endPointer.current = null;
      if (!dragging) return;
      setCarry(null);
      // The click that follows the release belongs to the drag, not to the
      // card's link or grip.
      swallowClick.current = true;
      window.setTimeout(() => {
        swallowClick.current = false;
      }, 0);
    };
    const onUp = (released: PointerEvent): void => {
      if (released.pointerId !== pointerId) return;
      const board = boardRef.current;
      // Read once more: the last move may be newer than the last frame.
      const target =
        dragging && board !== null
          ? slotUnder(board, rowId, released.clientX, released.clientY)
          : null;
      end();
      if (target !== null) latest.current.onDrop(rowId, target);
    };
    const onCancel = (cancelled: PointerEvent): void => {
      if (cancelled.pointerId === pointerId) end();
    };
    const onKeyDown = (pressed: KeyboardEvent): void => {
      if (pressed.key !== 'Escape' || !dragging) return;
      // Lets go of the card; the panel or dialog around the board stays.
      pressed.preventDefault();
      pressed.stopPropagation();
      end();
    };

    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener('pointermove', onMove, { signal });
    window.addEventListener('pointerup', onUp, { signal });
    window.addEventListener('pointercancel', onCancel, { signal });
    window.addEventListener('blur', end, { signal });
    window.addEventListener('keydown', onKeyDown, { signal, capture: true });
    document.addEventListener('selectstart', (selecting) => selecting.preventDefault(), { signal });
    endPointer.current = end;
  };

  const held = (rowId: string): CardSlot | null => {
    const now = latest.current.carry;
    return now !== null && now.by === 'keyboard' && now.rowId === rowId ? now.slot : null;
  };

  const cancelKeyboard = (rowId: string): void => {
    const slot = held(rowId);
    if (slot === null) return;
    setCarry(null);
    latest.current.onKeyboard('cancelled', rowId, slot);
  };

  return {
    boardRef,
    carry,
    /** The copy under the pointer; placed as soon as it is on the page. */
    ghostRef: (node: HTMLElement | null): void => {
      ghostNode.current = node;
      placeGhost();
    },
    cardProps: (rowId: string) => ({
      [BOARD_CARD_ATTRIBUTE]: rowId,
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => startPointer(event, rowId),
      // A link or a picture on the card would start the browser's own drag.
      onDragStart: (event: React.DragEvent) => event.preventDefault(),
      onClickCapture: (event: React.MouseEvent) => {
        if (!swallowClick.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
    }),
    gripProps: (rowId: string) => ({
      [CARD_GRIP_ATTRIBUTE]: '',
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        const slot = held(rowId);
        if (slot !== null) {
          setCarry(null);
          refocus.current = rowId;
          latest.current.onDrop(rowId, slot);
          return;
        }
        // A tap has no arrow keys to follow it; a finger drags.
        if ((event.nativeEvent as PointerEvent).pointerType === 'touch') return;
        const from = slotOfCard(latest.current.columns, rowId);
        if (from === null) return;
        // Safari does not focus a clicked button.
        event.currentTarget.focus();
        setCarry({ rowId, by: 'keyboard', slot: from, width: 0 });
        latest.current.onKeyboard('grabbed', rowId, from);
      },
      onKeyDown: (event: React.KeyboardEvent) => {
        const slot = held(rowId);
        if (slot === null) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          cancelKeyboard(rowId);
          return;
        }
        const step = STEPS[event.key];
        if (step === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        const next = stepSlot(latest.current.columns, rowId, slot, step);
        setCarry({ rowId, by: 'keyboard', slot: next, width: 0 });
        latest.current.onKeyboard('over', rowId, next);
      },
      onBlur: () => cancelKeyboard(rowId),
    }),
  };
}

function gripOf(board: HTMLElement | null, rowId: string): HTMLElement | null {
  return (
    board?.querySelector<HTMLElement>(
      `[${BOARD_CARD_ATTRIBUTE}="${CSS.escape(rowId)}"] [${CARD_GRIP_ATTRIBUTE}]`,
    ) ?? null
  );
}
