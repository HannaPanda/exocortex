'use client';

import * as React from 'react';

import { followDroppedNewTabClick } from '@/lib/external-links';

/**
 * Makes every `target="_blank"` anchor work in an installed app on Firefox
 * for Android (issue #352), where the browser drops a request for a new tab:
 * one listener on the document instead of a change at each of the anchors
 * (URL cells, chat answers, render and build downloads). It listens in the
 * bubbling phase, so a handler that already took the click over (the editor's
 * own link handling) has said so with `preventDefault` first.
 */
export function ExternalLinkFallback() {
  React.useEffect(() => {
    const onClick = (event: MouseEvent) => {
      followDroppedNewTabClick(event);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return null;
}
