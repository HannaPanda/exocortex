// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  flashJumpTarget,
  JUMP_SCROLL_QUIET_MS,
  JUMP_TARGET_CLASS,
  JUMP_TARGET_HOLD_MS,
  JUMP_TARGET_MAX_WAIT_MS,
  JUMP_TARGET_REDUCED_HOLD_MS,
  jumpTargetBox,
} from './jump-target';

/**
 * Issue #290: the heading a jump landed on is lit for a moment. What only a
 * browser shows (the real scroll, the fade) is in
 * `e2e/tests/page-outline.spec.ts`.
 */

let reduced = false;

beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced, media: query }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function rect(top: number, left: number, width: number, height: number): DOMRect {
  return DOMRect.fromRect({ x: left, y: top, width, height });
}

/** A scroller holding a positioned parent holding an editor with one heading. */
function page(headingHeight = 32): {
  scroller: HTMLElement;
  parent: HTMLElement;
  heading: HTMLElement;
} {
  const scroller = document.createElement('div');
  const parent = document.createElement('div');
  const root = document.createElement('div');
  root.className = 'ProseMirror';
  const heading = document.createElement('h2');
  heading.dataset.blockId = 'abcdefghijkl';
  root.append(heading);
  parent.append(root);
  scroller.append(parent);
  document.body.append(scroller);
  Object.defineProperty(root, 'offsetParent', { value: parent });
  vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(rect(100, 40, 700, 2000));
  vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue(rect(900, 64, 640, headingHeight));
  return { scroller, parent, heading };
}

function field(parent: HTMLElement): HTMLElement | null {
  return parent.querySelector<HTMLElement>(`.${JUMP_TARGET_CLASS}`);
}

describe('jumpTargetBox', () => {
  it('places the field in the parent, scrolled along with the text', () => {
    expect(
      jumpTargetBox({ top: 900.4, left: 64, width: 640.2, height: 31.6 }, { top: 100, left: 40 }),
    ).toEqual({ top: 800, left: 24, width: 640, height: 32 });
  });
});

describe('flashJumpTarget', () => {
  it('lights the heading at once, over its own box', () => {
    const { scroller, parent, heading } = page();
    flashJumpTarget(heading, scroller);
    const lit = field(parent);
    expect(lit?.dataset.state).toBe('fired');
    expect(lit?.getAttribute('aria-hidden')).toBe('true');
    expect(lit?.style.top).toBe('800px');
    expect(lit?.style.left).toBe('24px');
    expect(lit?.style.width).toBe('640px');
    expect(lit?.style.height).toBe('32px');
    // Under the text, inside the editor: isolated only while it is there.
    expect(parent.style.isolation).toBe('isolate');
  });

  it('holds while the page scrolls, then fades and goes', () => {
    const { scroller, parent, heading } = page();
    flashJumpTarget(heading, scroller);
    // Still scrolling: every scroll event moves the quiet window on.
    for (let step = 0; step < 5; step += 1) {
      vi.advanceTimersByTime(JUMP_SCROLL_QUIET_MS - 20);
      scroller.dispatchEvent(new Event('scroll'));
    }
    vi.advanceTimersByTime(JUMP_SCROLL_QUIET_MS + JUMP_TARGET_HOLD_MS - 1);
    expect(field(parent)?.dataset.state).toBe('fired');
    vi.advanceTimersByTime(1);
    expect(field(parent)?.dataset.state).toBe('settling');
    vi.advanceTimersByTime(600);
    expect(field(parent)).toBeNull();
    expect(parent.style.isolation).toBe('');
  });

  it('lets go even while the reader keeps scrolling', () => {
    const { scroller, parent, heading } = page();
    flashJumpTarget(heading, scroller);
    for (let elapsed = 0; elapsed < JUMP_TARGET_MAX_WAIT_MS; elapsed += 50) {
      vi.advanceTimersByTime(50);
      scroller.dispatchEvent(new Event('scroll'));
    }
    vi.advanceTimersByTime(JUMP_TARGET_HOLD_MS);
    expect(field(parent)?.dataset.state).toBe('settling');
  });

  it('with reduced motion, holds a little longer and goes without a fade', () => {
    reduced = true;
    const { parent, heading } = page();
    flashJumpTarget(heading, null);
    vi.advanceTimersByTime(JUMP_SCROLL_QUIET_MS + JUMP_TARGET_REDUCED_HOLD_MS - 1);
    expect(field(parent)?.dataset.state).toBe('fired');
    vi.advanceTimersByTime(1);
    expect(field(parent)).toBeNull();
  });

  it('shows one field at a time', () => {
    const { scroller, parent, heading } = page();
    flashJumpTarget(heading, scroller);
    flashJumpTarget(heading, scroller);
    expect(parent.querySelectorAll(`.${JUMP_TARGET_CLASS}`)).toHaveLength(1);
  });

  it('marks nothing for a heading that is not laid out', () => {
    const { scroller, parent, heading } = page(0);
    flashJumpTarget(heading, scroller);
    expect(field(parent)).toBeNull();
  });
});
