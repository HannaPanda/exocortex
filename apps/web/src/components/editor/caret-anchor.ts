import { type Editor } from '@tiptap/react';

/**
 * The part of a floating-ui virtual element Base UI's positioners read: a
 * rectangle asked for again on every layout, and the element it scrolls with.
 */
export interface CaretAnchor {
  getBoundingClientRect: () => DOMRect;
  contextElement: Element;
}

/**
 * The caret as something a popover can stand against (issue #382).
 *
 * The link, colour and emoji menus open from their toolbar buttons over a
 * selection; from the slash menu there is no button, only the place the
 * slash was typed, which is where the caret is once the query is gone. The
 * rectangle is read on every layout rather than once, so the menu follows the
 * line when the page scrolls under it.
 */
export function caretAnchor(editor: Editor): CaretAnchor {
  let last = new DOMRect();
  return {
    contextElement: editor.view.dom,
    getBoundingClientRect: () => {
      if (editor.isDestroyed) return last;
      try {
        const coords = editor.view.coordsAtPos(editor.state.selection.head);
        last = new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top);
      } catch {
        // A position the view cannot place (mid-update) keeps the last rectangle.
      }
      return last;
    },
  };
}

/**
 * Where the focus goes when a menu opened at the caret closes.
 *
 * There is no trigger to give it back to, so it goes back into the text
 * without moving the caret: what was just chosen (a colour, a mark) is
 * waiting there for the next keystroke. A click that put the focus somewhere
 * else keeps it there.
 */
export function returnFocusToText(editor: Editor): (closeType: string) => boolean {
  return (closeType) => {
    if (editor.isDestroyed) return true;
    const active = document.activeElement;
    if (
      closeType === 'keyboard' ||
      active === null ||
      active === document.body ||
      active.closest('[role="menu"],[role="dialog"]') !== null
    ) {
      editor.commands.focus(undefined, { scrollIntoView: false });
    }
    return false;
  };
}
