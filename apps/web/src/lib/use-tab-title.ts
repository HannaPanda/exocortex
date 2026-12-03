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
 * On leaving, the title is put back only while it is still ours: when the next
 * route has already rendered its own title, that one stays.
 */
export function useTabTitle(label: string | undefined): void {
  React.useEffect(() => {
    if (label === undefined) return undefined;
    const previous = window.document.title;
    const ours = tabTitle(label);
    window.document.title = ours;
    return () => {
      if (window.document.title === ours) window.document.title = previous;
    };
  }, [label]);
}
