'use client';

import * as React from 'react';

/** Keys that write or remove text, beside every key that types one character. */
const WRITING_KEYS: ReadonlySet<string> = new Set(['Enter', 'Backspace', 'Delete', 'Tab']);

/** Whether a key press writes into the page being edited. */
export function isWritingKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>) {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1 || WRITING_KEYS.has(event.key);
}

/** Whether an event target sits in the page editor rather than a field around it. */
function inPageEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('#exocortex-main .ProseMirror') !== null;
}

/**
 * How far the pointer has to travel, in CSS pixels, before the chrome comes
 * back (issue #355). A palm grazing the trackpad or a nudged desk moves the
 * pointer by a few pixels, rarely more than twenty; reaching for anything in
 * the chrome crosses hundreds. 48 sits well clear of the first and is spent
 * within the first tenth of a second of the second.
 */
export const RETURN_DISTANCE = 48;

/**
 * How long a pause, in milliseconds, ends one movement (issue #355). Travel
 * only adds up while the pointer keeps moving; after a rest this long it
 * starts from nothing again, so a few twitches over a minute of writing never
 * add up to a reach. A deliberate movement sends an event every frame.
 */
export const RETURN_PAUSE = 250;

/**
 * Adds up the pointer's travel into one movement and says when that movement
 * is a deliberate one. `reset` forgets what has been travelled, which the
 * hook does whenever the chrome steps back, so movement from before the
 * writing never counts towards bringing it back.
 */
export function createReturnGate(distance = RETURN_DISTANCE, pause = RETURN_PAUSE) {
  let travelled = 0;
  let lastAt = Number.NEGATIVE_INFINITY;
  return {
    move(dx: number, dy: number, at: number): boolean {
      if (at - lastAt > pause) travelled = 0;
      lastAt = at;
      travelled += Math.hypot(dx, dy);
      return travelled >= distance;
    },
    reset() {
      travelled = 0;
      lastAt = Number.NEGATIVE_INFINITY;
    },
  };
}

/**
 * The focus mode (issue #299): whether the chrome around the page should step
 * back right now. It does from the first key that writes into the page
 * editor, and comes back with a deliberate movement of the pointer (issue
 * #355: `RETURN_DISTANCE` within one movement, see `createReturnGate`), a
 * press anywhere, or the window losing focus. A key in any other field (the
 * chat, the search, a dialog) changes nothing, and neither does a shortcut,
 * because a person reaching for Ctrl + K is about to need the chrome. A
 * region holding the keyboard focus shows itself at once through the
 * stylesheet, whatever the pointer does.
 *
 * Movement is read from `movementX`/`movementY`: browsers send a pointer
 * event without movement when the page under a resting pointer changes, and
 * typing changes the page all the time.
 */
export function useTypingFocus(enabled: boolean): boolean {
  const [active, setActive] = React.useState(false);

  React.useEffect(() => {
    // Switched off, the answer is `false` below whatever was last seen.
    if (!enabled) return;
    const gate = createReturnGate();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !isWritingKey(event)) return;
      if (!inPageEditor(event.target)) return;
      gate.reset();
      setActive(true);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.movementX === 0 && event.movementY === 0) return;
      if (gate.move(event.movementX, event.movementY, event.timeStamp)) setActive(false);
    };
    const leave = () => setActive(false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', leave, true);
    window.addEventListener('blur', leave);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', leave, true);
      window.removeEventListener('blur', leave);
    };
  }, [enabled]);

  return enabled && active;
}
