// @vitest-environment jsdom
import { type NodeViewRendererProps } from '@tiptap/core';
import { type NodeView } from '@tiptap/pm/view';
import { describe, expect, it, vi } from 'vitest';

import { keepControlEvents, startedInControl } from './node-view-controls';

/**
 * Issue #404: a click into a database cell's date button selected the whole
 * database. What a browser shows (no amber field, the picker opens) is in
 * `e2e/tests/database-embed-highlight.spec.ts`.
 */

function block(html: string): HTMLElement {
  const dom = document.createElement('div');
  dom.innerHTML = html;
  document.body.append(dom);
  return dom;
}

function mousedownOn(target: Element, type = 'mousedown'): Event {
  const event = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

describe('startedInControl', () => {
  it('claims a click on the text inside a button', () => {
    const dom = block(
      '<div><button type="button"><svg></svg><span>24.12.2026</span></button></div>',
    );
    const span = dom.querySelector('span') as HTMLElement;
    expect(startedInControl(mousedownOn(span), dom)).toBe(true);
    expect(startedInControl(mousedownOn(dom.querySelector('svg') as Element), dom)).toBe(true);
  });

  it('claims a link, which Tiptap does not count as an input', () => {
    const dom = block('<table><tr><td><a href="/x"><span>Erste Zeile</span></a></td></tr></table>');
    expect(startedInControl(mousedownOn(dom.querySelector('span') as Element), dom)).toBe(true);
  });

  it('leaves the frame around the controls to ProseMirror', () => {
    const dom = block('<div class="embed-header"><span class="embed-title">Aufgaben</span></div>');
    expect(startedInControl(mousedownOn(dom.querySelector('.embed-title') as Element), dom)).toBe(
      false,
    );
    expect(startedInControl(mousedownOn(dom), dom)).toBe(false);
  });

  it('leaves a drag to ProseMirror even when it starts on a control', () => {
    const dom = block('<button type="button"><span>x</span></button>');
    const span = dom.querySelector('span') as Element;
    expect(startedInControl(mousedownOn(span, 'dragstart'), dom)).toBe(false);
    expect(startedInControl(mousedownOn(span, 'drop'), dom)).toBe(false);
  });

  it('ignores a control outside the block, such as one around the editor', () => {
    const outside = document.createElement('button');
    const dom = document.createElement('div');
    const inner = document.createElement('span');
    dom.append(inner);
    outside.append(dom);
    document.body.append(outside);
    expect(startedInControl(mousedownOn(inner), dom)).toBe(false);
  });
});

describe('keepControlEvents', () => {
  it('stops control events and asks the renderer about the rest', () => {
    const dom = block('<button type="button"><span>x</span></button><p>frame</p>');
    const own = vi.fn(() => false);
    const view = keepControlEvents(() => ({ dom, stopEvent: own }) as unknown as NodeView)(
      {} as NodeViewRendererProps,
    );
    expect(view.stopEvent?.(mousedownOn(dom.querySelector('span') as Element))).toBe(true);
    expect(own).not.toHaveBeenCalled();
    expect(view.stopEvent?.(mousedownOn(dom.querySelector('p') as Element))).toBe(false);
    expect(own).toHaveBeenCalledTimes(1);
  });
});
