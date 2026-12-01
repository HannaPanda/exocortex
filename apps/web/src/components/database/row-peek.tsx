'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { useRowPeekCommands } from '@/components/palette/row-peek-commands';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { opensWithNewHistoryStep, peekAddress, peekIdOf } from './row-peek-address';
import { createPeekOrderStore, neighboursOf, type PeekOrderStore } from './row-peek-order';

/**
 * A row of a database opened beside it, as a page in a side panel (issue
 * #239, Notion's "side peek").
 *
 * The open row is the address (`?p=<id>`, see `row-peek-address.ts`), so the
 * table underneath never re-renders for it: its filters, sort, selection and
 * scroll position are simply left alone. The address is changed through the
 * browser's own history API, which Next.js folds into its router without a
 * server round trip.
 */
export interface RowPeek {
  /** The row open beside the page, or `null`. */
  peekId: string | null;
  /**
   * Opens `rowId`, or switches the open panel to it. `selectTitle` is for a
   * row that was just made: its name is focused and selected, ready to be
   * typed over.
   */
  open: (rowId: string, options?: { selectTitle?: boolean }) => void;
  close: () => void;
  /**
   * The rows before and after the open one, as the view beside it lists them
   * (issue #332), and the step to either. `null` at either end, and where no
   * view shows the open row.
   */
  previous: string | null;
  next: string | null;
  step: (direction: 'previous' | 'next') => void;
  /** The row whose title should be selected once it has loaded. */
  selectTitleFor: string | null;
  /** Called by the panel once the title took the focus. */
  titleSelected: () => void;
  workspaceId: string;
}

const RowPeekContext = React.createContext<RowPeek | null>(null);
const PeekOrderContext = React.createContext<PeekOrderStore | null>(null);

/**
 * Reports the rows a view shows, in its order, so the side panel can step
 * through them (issue #332). Pass the ids exactly as the view lays them out.
 */
export function useRowPeekOrder(rowIds: readonly string[]): void {
  const store = React.useContext(PeekOrderContext);
  const key = React.useId();
  React.useEffect(() => {
    store?.report(key, rowIds);
  }, [key, rowIds, store]);
  React.useEffect(() => () => store?.remove(key), [key, store]);
}

/**
 * The side panel of the page this is called in, or `null` where there is none
 * (a database rendered outside a document view). Callers fall back to opening
 * the row as its own page.
 */
export function useRowPeek(): RowPeek | null {
  return React.useContext(RowPeekContext);
}

/** Marks every control that opens a row, so the focus can come back to it. */
export const PEEK_TRIGGER_ATTRIBUTE = 'data-peek-trigger';

/**
 * Whether an Escape is meant for something other than the panel: a menu, a
 * popover or a dialog closes first, and a field outside the panel keeps it.
 */
function escapeBelongsElsewhere(target: EventTarget | null, panel: Element | null): boolean {
  if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') !== null) {
    return true;
  }
  if (!(target instanceof HTMLElement)) return false;
  if (panel?.contains(target) === true) return false;
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  );
}

/** Marks the open panel in the DOM; `use-row-actions.tsx` reads it too. */
export const ROW_PEEK_ATTRIBUTE = 'data-row-peek';

/** Something that floats above the page and takes a click or a key first. */
const LAYER_OPEN = '[role="dialog"], [role="menu"], [role="listbox"]';

/**
 * What a click outside the panel lands on that is not free space (issue
 * #332): a control, text being written, or a row, which switches the panel
 * to itself or is being edited beside it.
 */
const NOT_FREE_SPACE = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="separator"]',
  'tbody tr',
  `[${PEEK_TRIGGER_ATTRIBUTE}]`,
].join(', ');

/**
 * Alt+K and Alt+J step to the previous and the next row, as in Notion. Read
 * from `code`, not `key`: on a Mac the Option key turns J into "∆".
 */
function stepOf(event: KeyboardEvent): 'previous' | 'next' | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.code === 'KeyK') return 'previous';
  if (event.code === 'KeyJ') return 'next';
  return null;
}

function blurInside(panel: Element | null): void {
  // A title being typed is committed on blur, so it is blurred before the
  // panel and its field go away.
  const active = document.activeElement;
  if (active instanceof HTMLElement && panel?.contains(active) === true) active.blur();
}

export function RowPeekProvider({
  workspaceId,
  documentId,
  children,
}: {
  workspaceId: string;
  /** The page the address names; it is never opened beside itself. */
  documentId: string;
  children: React.ReactNode;
}) {
  const search = useSearchParams();
  const peekId = peekIdOf(search, documentId);
  const current = React.useRef(peekId);
  React.useLayoutEffect(() => {
    current.current = peekId;
  });

  /** Whether the open panel added the step Back would remove. */
  const pushed = React.useRef(false);
  /** Where the focus was when the panel opened, to hand it back on close. */
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const [selectTitleFor, setSelectTitleFor] = React.useState<string | null>(null);
  const hrefs = useDocumentHrefs();
  const [orderStore] = React.useState(createPeekOrderStore);
  const orders = React.useSyncExternalStore(
    orderStore.subscribe,
    orderStore.snapshot,
    orderStore.snapshot,
  );
  const { previous: previousRow, next: nextRow } = neighboursOf(orders, peekId);

  const open = React.useCallback((rowId: string, options?: { selectTitle?: boolean }): void => {
    const before = current.current;
    if (before === null) {
      const active = document.activeElement;
      returnFocus.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
    }
    if (options?.selectTitle === true) setSelectTitleFor(rowId);
    if (before === rowId) return;
    const address = peekAddress(window.location, rowId);
    if (opensWithNewHistoryStep(before)) {
      window.history.pushState(null, '', address);
      pushed.current = true;
    } else {
      window.history.replaceState(null, '', address);
    }
  }, []);

  const close = React.useCallback((): void => {
    if (current.current === null) return;
    // Back, when opening the panel was a step of its own: closing it and the
    // browser's Back button are then the same thing, and a later Back leaves
    // the database rather than reopening a row.
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState(null, '', peekAddress(window.location, null));
  }, []);

  // Closed by any route (the button, Escape, Back): the focus goes back to
  // the row the panel showed last, the one the reader was just looking at, or
  // else to whatever opened the panel.
  const previous = React.useRef(peekId);
  React.useEffect(() => {
    const was = previous.current;
    previous.current = peekId;
    if (peekId !== null || was === null) return;
    pushed.current = false;
    const remembered = returnFocus.current;
    returnFocus.current = null;
    const target =
      document.querySelector<HTMLElement>(`[${PEEK_TRIGGER_ATTRIBUTE}="${CSS.escape(was)}"]`) ??
      (remembered?.isConnected === true ? remembered : null);
    // `preventScroll`: the table stays where the reader left it.
    target?.focus({ preventScroll: true });
  }, [peekId]);

  const neighbours = React.useRef({ previous: previousRow, next: nextRow });
  React.useLayoutEffect(() => {
    neighbours.current = { previous: previousRow, next: nextRow };
  });
  const step = React.useCallback(
    (direction: 'previous' | 'next'): void => {
      const target = neighbours.current[direction];
      if (target === null) return;
      blurInside(document.querySelector(`[${ROW_PEEK_ATTRIBUTE}]`));
      open(target);
    },
    [open],
  );

  // Escape closes the panel, unless it was meant for something else; Alt+K
  // and Alt+J step through the rows (issue #332).
  React.useEffect(() => {
    if (peekId === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const direction = stepOf(event);
      if (direction !== null) {
        if (document.querySelector(LAYER_OPEN) !== null) return;
        event.preventDefault();
        step(direction);
        return;
      }
      if (event.key !== 'Escape') return;
      const panel = document.querySelector(`[${ROW_PEEK_ATTRIBUTE}]`);
      if (escapeBelongsElsewhere(event.target, panel)) return;
      blurInside(panel);
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, peekId, step]);

  // A click on free space beside the panel closes it (issue #332). Only
  // within the page the panel lies over, and never on a row: a row switches
  // the panel to itself, or is a row being edited beside it.
  React.useEffect(() => {
    if (peekId === null) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      const panel = document.querySelector(`[${ROW_PEEK_ATTRIBUTE}]`);
      const area = panel?.parentElement;
      if (panel === null || area === null || area === undefined) return;
      if (panel.contains(event.target) || !area.contains(event.target)) return;
      if (event.target.closest(NOT_FREE_SPACE) !== null) return;
      if (document.querySelector(LAYER_OPEN) !== null) return;
      blurInside(panel);
      close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [close, peekId]);

  useRowPeekCommands({
    open: peekId !== null,
    pageHref: peekId === null ? null : hrefs.href(workspaceId, peekId, 'PAGE'),
    close,
    hasPrevious: previousRow !== null,
    hasNext: nextRow !== null,
    step,
  });

  const titleSelected = React.useCallback(() => setSelectTitleFor(null), []);
  const value = React.useMemo(
    (): RowPeek => ({
      peekId,
      open,
      close,
      previous: previousRow,
      next: nextRow,
      step,
      selectTitleFor,
      titleSelected,
      workspaceId,
    }),
    [close, nextRow, open, peekId, previousRow, selectTitleFor, step, titleSelected, workspaceId],
  );
  return (
    <PeekOrderContext.Provider value={orderStore}>
      <RowPeekContext.Provider value={value}>{children}</RowPeekContext.Provider>
    </PeekOrderContext.Provider>
  );
}

/**
 * A link to a row that opens it beside the database instead (issue #239).
 *
 * A plain click opens the side panel; anything that means "somewhere else"
 * (Strg or Cmd, Shift, the middle button) stays the browser's, so a row can
 * still go into a new tab. Without a panel to open, it is an ordinary link.
 */
export function RowPeekLink({
  workspaceId,
  rowId,
  className,
  title,
  children,
  testId,
}: {
  workspaceId: string;
  rowId: string;
  className?: string;
  title?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const peek = useRowPeek();
  const hrefs = useDocumentHrefs();
  return (
    <Link
      href={hrefs.href(workspaceId, rowId, 'PAGE')}
      className={className}
      title={title}
      data-testid={testId}
      {...{ [PEEK_TRIGGER_ATTRIBUTE]: rowId }}
      aria-current={peek?.peekId === rowId ? 'true' : undefined}
      onClick={(event) => {
        if (peek === null) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        peek.open(rowId);
      }}
    >
      {children}
    </Link>
  );
}
