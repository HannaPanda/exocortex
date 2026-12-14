import { type NodeViewRenderer } from '@tiptap/core';
import { type ReactNodeViewProps, ReactNodeViewRenderer } from '@tiptap/react';
import { type ComponentType } from 'react';

/**
 * A click on a control inside a live block stays the control's (issue #404).
 *
 * Tiptap leaves an event inside a node view to the node view only when its
 * *target* is an input, a button, a select or a textarea. A click lands on the
 * innermost element, though, and a database cell's date button holds an icon
 * and a `span` with the date: the target is the `span`, Tiptap hands the
 * mousedown to ProseMirror, and ProseMirror selects the whole database as a
 * node. That is the amber field which appeared over the table on a click into
 * a date cell, and it would have let Backspace remove the database while the
 * person was picking a day. A link inside the block (a row's name) took the
 * same way, because Tiptap's list does not name `a` at all.
 *
 * So an event whose target sits inside a control of the block is the block's
 * own. Everything else keeps Tiptap's rule: the frame around the controls
 * still selects the block on a click, and the block handle still drags it.
 */

/**
 * The class on the node view element of a live view (a database, a saved
 * query) that breaks out of the reading measure. It sits on ProseMirror's own
 * element rather than on the frame inside it, because that element is the one
 * every mark is drawn on: the selected node, an agent's edit, the block
 * handle. A frame wider than its node view element left every one of them a
 * measure-wide band across the middle of the table (issue #404).
 */
export const WIDE_BLOCK_CLASS = 'exocortex-wide-block';

/** What counts as a control: what a person clicks to act, not to place a caret. */
const CONTROL_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="tab"]',
  '[contenteditable="true"]',
].join(', ');

/** Whether `event` started inside a control that belongs to the node view `dom`. */
export function startedInControl(event: Event, dom: Node): boolean {
  // A drag or a drop is ProseMirror's however it started: that is how a block
  // is moved, and the handle is outside the block anyway.
  if (event.type.startsWith('drag') || event.type === 'drop') return false;
  const target = event.target;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  const control = target.closest(CONTROL_SELECTOR);
  return control !== null && control !== dom && dom.contains(control);
}

/**
 * Wraps a node view renderer so events from the block's controls never reach
 * ProseMirror; every other event is decided by the renderer's own
 * `stopEvent`.
 */
export function keepControlEvents(render: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const view = render(props);
    const fallback = view.stopEvent?.bind(view);
    view.stopEvent = (event: Event): boolean =>
      startedInControl(event, view.dom) || (fallback?.(event) ?? false);
    return view;
  };
}

/** One live view's renderer: the wide block's class, its controls kept. */
function liveViewRenderer(view: ComponentType<ReactNodeViewProps>): NodeViewRenderer {
  return keepControlEvents(ReactNodeViewRenderer(view, { className: WIDE_BLOCK_CLASS }));
}

/** The renderers for the two live views, a database and a saved query. */
export function liveViewRenderers(
  databaseEmbed: ComponentType<ReactNodeViewProps>,
  savedQueryEmbed: ComponentType<ReactNodeViewProps>,
): { databaseEmbed: NodeViewRenderer; savedQueryEmbed: NodeViewRenderer } {
  return {
    databaseEmbed: liveViewRenderer(databaseEmbed),
    savedQueryEmbed: liveViewRenderer(savedQueryEmbed),
  };
}
