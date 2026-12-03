'use client';

import * as React from 'react';

import { tabTitle } from './tab-title';

/**
 * Names the tab after what this screen shows. The server only ever renders the
 * generic route title, because it does not read the page; the name arrives
 * with the data, which the API hands out only to a reader who may see it, so a
 * page without read access never names itself here. `undefined` means not
 * loaded or not allowed, and leaves the route's own title.
 *
 * Every rename reaches this through the query the screen already keeps live
 * (the application events invalidate it), so another person's or the AI's
 * rename renames the tab too.
 *
 * The route's own title can land after the name: Next streams metadata, so
 * on a page whose data was already cached the generic "Seite · eXocortex"
 * arrives once the name is set and would replace it. A watch on `<head>` puts
 * the name back while the address is still this screen's. Once the address
 * has moved on, the next route's title is left alone, and on leaving the
 * title is put back only while it is still ours.
 */
export function useTabTitle(label: string | undefined): void {
  React.useEffect(() => {
    if (label === undefined) return undefined;
    const previous = window.document.title;
    const ours = tabTitle(label);
    const path = window.location.pathname;
    window.document.title = ours;
    const observer = new MutationObserver(() => {
      if (window.document.title !== ours && window.location.pathname === path) {
        window.document.title = ours;
      }
    });
    observer.observe(window.document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      if (window.document.title === ours) window.document.title = previous;
    };
  }, [label]);
}
