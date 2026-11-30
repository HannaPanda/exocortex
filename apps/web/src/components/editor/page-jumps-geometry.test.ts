import { describe, expect, it } from 'vitest';

import { isLongPage, jumpsFitBeside, pageJumpOffer } from './page-jumps-geometry';

const SCREEN = 800;

describe('page jumps (issue #292)', () => {
  it('counts a page as long from three screens on', () => {
    expect(isLongPage({ scrollTop: 0, clientHeight: SCREEN, scrollHeight: 2.9 * SCREEN })).toBe(
      false,
    );
    expect(isLongPage({ scrollTop: 0, clientHeight: SCREEN, scrollHeight: 3 * SCREEN })).toBe(true);
  });

  it('offers nothing on a short page or before the layout exists', () => {
    expect(pageJumpOffer({ scrollTop: 0, clientHeight: SCREEN, scrollHeight: SCREEN })).toEqual({
      start: false,
      end: false,
    });
    expect(pageJumpOffer({ scrollTop: 0, clientHeight: 0, scrollHeight: 5000 })).toEqual({
      start: false,
      end: false,
    });
  });

  it('offers the end at the start and the start at the end', () => {
    const height = 6 * SCREEN;
    expect(pageJumpOffer({ scrollTop: 0, clientHeight: SCREEN, scrollHeight: height })).toEqual({
      start: false,
      end: true,
    });
    expect(
      pageJumpOffer({ scrollTop: height - SCREEN, clientHeight: SCREEN, scrollHeight: height }),
    ).toEqual({ start: true, end: false });
  });

  it('offers both in the middle, and neither direction within a screen of its end', () => {
    const height = 6 * SCREEN;
    expect(
      pageJumpOffer({ scrollTop: 2.5 * SCREEN, clientHeight: SCREEN, scrollHeight: height }),
    ).toEqual({ start: true, end: true });
    expect(
      pageJumpOffer({ scrollTop: SCREEN, clientHeight: SCREEN, scrollHeight: height }).start,
    ).toBe(false);
    expect(
      pageJumpOffer({ scrollTop: 4 * SCREEN, clientHeight: SCREEN, scrollHeight: height }).end,
    ).toBe(false);
  });

  it('keeps the buttons beside the text only where the margin holds them', () => {
    expect(jumpsFitBeside(59)).toBe(false);
    expect(jumpsFitBeside(60)).toBe(true);
  });
});
