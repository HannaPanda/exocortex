import { prefersReducedMotion } from '@exocortex/ui';

/**
 * The heading a jump landed on, lit for a moment (issue #290).
 *
 * A jump from the outline, from a table of contents or from a section link
 * (`#blockId`) moves the page; without a mark the reader has to find the
 * heading again among the lines that scrolled past. So the place is shown the
 * way the product says "you are here": a field in `accent-strong` over the
 * heading, at full strength the moment it is chosen, held until the scroll
 * has arrived and a little after, then let go over `duration-settle`. About a
 * second in all. Under `prefers-reduced-motion` the page jumps instead of
 * gliding and the field goes without a fade (`styles.css` collapses every
 * transition), so it is a short mark with no movement.
 *
 * How it is drawn: one element in the editor's positioned parent, the way the
 * caret's mark (`active-block-marker.ts`) and the drop line are, never a class
 * or a decoration on the heading, laid under the text like a block
 * selection's field. The jump is reading, not editing: nothing
 * reaches the document, its history or the selection, and the editor's DOM
 * observer never sees a change it could parse. `globals.css` paints it.
 */

/** The class the field carries; `globals.css` draws it. */
export const JUMP_TARGET_CLASS = 'exocortex-jump-target';

/** How long the field stays at full strength once the page has stopped. */
export const JUMP_TARGET_HOLD_MS = 520;
/** The same with reduced motion: no fade follows, so it stays a little longer. */
export const JUMP_TARGET_REDUCED_HOLD_MS = 900;
/** No scroll event for this long: the page has arrived (or never moved). */
export const JUMP_SCROLL_QUIET_MS = 140;
/** A reader who keeps scrolling does not keep the field alive past this. */
export const JUMP_TARGET_MAX_WAIT_MS = 1600;
/** The fade (`duration-settle`, 480 ms) and a margin, then the element goes. */
const SETTLE_REMOVE_MS = 600;

export interface JumpTargetBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * The field's box in the coordinates of the positioned parent it is drawn
 * into. `origin` is the parent's client box less its scroll offset, so the
 * field scrolls with the text it marks. Rounded, so two measurements of the
 * same heading agree.
 */
export function jumpTargetBox(
  target: { top: number; left: number; width: number; height: number },
  origin: { top: number; left: number },
): JumpTargetBox {
  return {
    top: Math.round(target.top - origin.top),
    left: Math.round(target.left - origin.left),
    width: Math.max(0, Math.round(target.width)),
    height: Math.max(0, Math.round(target.height)),
  };
}

/** The field each parent shows, so a second jump replaces the first. */
const current = new WeakMap<HTMLElement, () => void>();

/**
 * Lights `element` (a block in an editor) and lets it go once the page has
 * stopped. `scroller` is the container the jump scrolls, whose scroll events
 * say when it has arrived; without one the page is taken to be still.
 * Returns a function that takes the field away at once.
 */
export function flashJumpTarget(element: HTMLElement, scroller: HTMLElement | null): () => void {
  const root = element.closest('.ProseMirror');
  const parent = root instanceof HTMLElement ? root.offsetParent : null;
  if (!(parent instanceof HTMLElement)) return () => undefined;
  const rect = element.getBoundingClientRect();
  // A block that is not laid out (inside a collapsed section) has no place.
  if (rect.height === 0) return () => undefined;

  current.get(parent)?.();
  const view = parent.ownerDocument.defaultView ?? window;
  const reduced = prefersReducedMotion();
  const parentRect = parent.getBoundingClientRect();
  const box = jumpTargetBox(rect, {
    top: parentRect.top - parent.scrollTop,
    left: parentRect.left - parent.scrollLeft,
  });

  const field = parent.ownerDocument.createElement('div');
  field.className = JUMP_TARGET_CLASS;
  field.setAttribute('aria-hidden', 'true');
  field.dataset.testid = 'jump-target';
  field.dataset.state = 'fired';
  field.style.top = `${String(box.top)}px`;
  field.style.left = `${String(box.left)}px`;
  field.style.width = `${String(box.width)}px`;
  field.style.height = `${String(box.height)}px`;
  // The field lies under the text (`z-index: -1`), which only stays inside
  // the editor while the parent is a stacking context of its own. Isolated
  // only while the field is there, so nothing else in the editor ever stacks
  // differently for longer than a jump.
  const isolated = parent.style.isolation === 'isolate';
  if (!isolated) parent.style.isolation = 'isolate';
  parent.appendChild(field);

  const timers = new Set<number>();
  const later = (ms: number, run: () => void): void => {
    const id = view.setTimeout(() => {
      timers.delete(id);
      run();
    }, ms);
    timers.add(id);
  };
  const clearTimers = (): void => {
    for (const id of timers) view.clearTimeout(id);
    timers.clear();
  };

  let quiet: number | null = null;
  let settling = false;
  const stopListening = (): void => {
    scroller?.removeEventListener('scroll', onScroll);
  };
  const remove = (): void => {
    stopListening();
    clearTimers();
    if (quiet !== null) view.clearTimeout(quiet);
    field.remove();
    if (!isolated) parent.style.removeProperty('isolation');
    if (current.get(parent) === remove) current.delete(parent);
  };
  const settle = (): void => {
    if (settling) return;
    settling = true;
    stopListening();
    if (quiet !== null) view.clearTimeout(quiet);
    clearTimers();
    later(reduced ? JUMP_TARGET_REDUCED_HOLD_MS : JUMP_TARGET_HOLD_MS, () => {
      if (reduced) {
        remove();
        return;
      }
      field.dataset.state = 'settling';
      later(SETTLE_REMOVE_MS, remove);
    });
  };
  const waitForQuiet = (): void => {
    if (quiet !== null) view.clearTimeout(quiet);
    quiet = view.setTimeout(settle, JUMP_SCROLL_QUIET_MS);
  };
  function onScroll(): void {
    waitForQuiet();
  }

  scroller?.addEventListener('scroll', onScroll, { passive: true });
  waitForQuiet();
  later(JUMP_TARGET_MAX_WAIT_MS, settle);
  current.set(parent, remove);
  return remove;
}
