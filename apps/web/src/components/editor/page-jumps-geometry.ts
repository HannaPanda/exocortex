/**
 * When a page offers its jump buttons (issue #292), as pure arithmetic over
 * the scroll container, so the rule is tested without a browser.
 */

export interface PageScroll {
  /** The scroll container's `scrollTop`. */
  scrollTop: number;
  /** Its visible height (`clientHeight`): one screen of the page. */
  clientHeight: number;
  /** Its whole height (`scrollHeight`), the room past the end included. */
  scrollHeight: number;
}

/**
 * How many screens past the first a page has to reach before it is "clearly
 * longer than the screen". Two: on a page of three screens or more, scrolling
 * to the end by hand is several swipes on a phone; on one of two screens it is
 * one, and a button would be decoration.
 */
export const LONG_PAGE_SCREENS = 2;

/**
 * Whether a page is long enough to get jump buttons and palette commands at
 * all. Measured in screens, so the same page counts as long on a phone and
 * may not on a tall monitor, which is the point.
 */
export function isLongPage(scroll: PageScroll): boolean {
  if (scroll.clientHeight <= 0) return false;
  return scroll.scrollHeight - scroll.clientHeight >= LONG_PAGE_SCREENS * scroll.clientHeight;
}

export interface PageJumpOffer {
  /** "Zum Seitenanfang": shown once the start is more than a screen above. */
  start: boolean;
  /** "Zum Seitenende": shown while the end is more than a screen below. */
  end: boolean;
}

/**
 * Which way there is somewhere to go. A button only stands where pressing it
 * would move the page by more than one screen: within a screen of either end,
 * a flick does the same, and a button that comes and goes with every line
 * scrolled would flicker.
 */
export function pageJumpOffer(scroll: PageScroll): PageJumpOffer {
  if (!isLongPage(scroll)) return { start: false, end: false };
  const below = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
  return {
    start: scroll.scrollTop > scroll.clientHeight,
    end: below > scroll.clientHeight,
  };
}

/** The width the buttons take beside the text: a 44 pixel button and air on both sides. */
export const JUMP_LANE = 44 + 16;

/**
 * Whether the buttons stand beside the text rather than on it, given the room
 * between the text's right edge and the visible area's (`free`). Where they do
 * not, they step aside while somebody writes, the way the phone's outline
 * button does: they would sit on the line being typed.
 */
export function jumpsFitBeside(free: number): boolean {
  return free >= JUMP_LANE;
}
