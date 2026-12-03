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
 * The focus mode (issue #299): whether the chrome around the page should step
 * back right now. It does from the first key that writes into the page
 * editor, and comes back with the first real movement of the pointer, a
 * press anywhere, or the window losing focus. A key in any other field (the
 * chat, the search, a dialog) changes nothing, and neither does a shortcut,
 * because a person reaching for Ctrl + K is about to need the chrome.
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !isWritingKey(event)) return;
      if (inPageEditor(event.target)) setActive(true);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.movementX !== 0 || event.movementY !== 0) setActive(false);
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
