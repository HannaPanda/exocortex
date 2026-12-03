/**
 * Whether this page should stand still (issue #299).
 *
 * Two answers make it still: the operating system's `prefers-reduced-motion`,
 * which is a need and always wins, and the account's own choice "Animationen:
 * aus", which `MotionSync` writes onto the root element as
 * `data-motion="off"`. CSS reads the same two through the `motion-safe` and
 * `motion-reduce` variants and the base layer in `styles.css`; this is the
 * same question for code that scrolls or moves by itself.
 */
export const MOTION_ATTRIBUTE = 'data-motion';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  return document.documentElement.getAttribute(MOTION_ATTRIBUTE) === 'off';
}

/** Whether the account asked for more motion, and the system does not forbid it. */
export function prefersMoreMotion(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return document.documentElement.getAttribute(MOTION_ATTRIBUTE) === 'more';
}
