'use client';

import * as React from 'react';

/**
 * Whether an element has come near the screen at least once.
 *
 * For content that is expensive to ask for and may never be looked at: a box
 * far down a start page (issue #432) loads nothing until the reader scrolls
 * towards it, and keeps what it loaded once it is there. The margin starts
 * the request a little before the box arrives. Without an
 * `IntersectionObserver` everything counts as seen.
 */
export function useSeenOnce<T extends Element>(
  rootMargin = '200px',
): [React.RefCallback<T>, boolean] {
  const [seen, setSeen] = React.useState(false);
  const ref = React.useCallback(
    (node: T | null) => {
      if (node === null || seen) return undefined;
      if (typeof IntersectionObserver === 'undefined') {
        setSeen(true);
        return undefined;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setSeen(true);
            observer.disconnect();
          }
        },
        { rootMargin },
      );
      observer.observe(node);
      return () => observer.disconnect();
    },
    [rootMargin, seen],
  );
  return [ref, seen];
}
