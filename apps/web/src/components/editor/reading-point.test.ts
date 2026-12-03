import { describe, expect, it } from 'vitest';

import { type ReadingPointInput, readingPointOf, readingPointShift } from './reading-point';

/**
 * Issue #344: the reader's place across a change of the page's width. What
 * only a browser shows (the real rewrap, the palette taking the focus) is in
 * `e2e/tests/page-width-switch.spec.ts`.
 */

const viewport = { top: 100, bottom: 900 };

function input(overrides: Partial<ReadingPointInput>): ReadingPointInput {
  return {
    scrollTop: 5000,
    below: 4000,
    viewport,
    caret: null,
    topBlock: { index: 12, span: { top: 60, bottom: 260 } },
    ...overrides,
  };
}

describe('readingPointOf', () => {
  it('has nothing to keep at the very top of the page', () => {
    expect(readingPointOf(input({ scrollTop: 0 }))).toBeNull();
  });

  it('is the end when the page is scrolled to its end', () => {
    expect(readingPointOf(input({ below: 0 }))).toEqual({ kind: 'end' });
    expect(readingPointOf(input({ below: 1.5 }))).toEqual({ kind: 'end' });
  });

  it('is the caret while it is in view, at its height on the screen', () => {
    expect(readingPointOf(input({ caret: { top: 400, bottom: 420 } }))).toEqual({
      kind: 'caret',
      offset: 300,
    });
  });

  it('is the top block when the caret is out of view', () => {
    expect(readingPointOf(input({ caret: { top: 1200, bottom: 1220 } }))).toEqual({
      kind: 'block',
      index: 12,
      fraction: 0.2,
    });
  });

  it('keeps a block that starts below the top edge at its start', () => {
    expect(
      readingPointOf(input({ topBlock: { index: 3, span: { top: 150, bottom: 200 } } })),
    ).toEqual({ kind: 'block', index: 3, fraction: 0 });
  });

  it('has nothing to keep without a block in view', () => {
    expect(readingPointOf(input({ topBlock: null }))).toBeNull();
  });
});

describe('readingPointShift', () => {
  const none = (): null => null;

  it('scrolls the caret back to its old height', () => {
    expect(
      readingPointShift(
        { kind: 'caret', offset: 300 },
        { viewport, caret: { top: 150, bottom: 170 }, block: none },
      ),
    ).toBe(-250);
  });

  it('puts the same share of the top block back at the top edge', () => {
    // The block was a fifth past the edge; rewrapped to 100 pixels starting
    // at 700, its fifth is at 720, so the page moves by 620.
    expect(
      readingPointShift(
        { kind: 'block', index: 12, fraction: 0.2 },
        {
          viewport,
          caret: null,
          block: (index) => (index === 12 ? { top: 700, bottom: 800 } : null),
        },
      ),
    ).toBe(620);
  });

  it('moves nothing for a place the page no longer has, or for the end', () => {
    expect(
      readingPointShift(
        { kind: 'block', index: 40, fraction: 0 },
        { viewport, caret: null, block: none },
      ),
    ).toBeNull();
    expect(
      readingPointShift({ kind: 'caret', offset: 10 }, { viewport, caret: null, block: none }),
    ).toBeNull();
    expect(readingPointShift({ kind: 'end' }, { viewport, caret: null, block: none })).toBeNull();
  });
});
