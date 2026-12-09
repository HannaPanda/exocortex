import * as React from 'react';

/**
 * Opens a menu from outside whenever `request` changes to a new number.
 *
 * A counter rather than a boolean, so asking twice opens twice, and only a
 * new number is a request, never the one the menu was mounted with. The link
 * menu's hover "Bearbeiten" (issue #293) and the slash menu's link, colour and
 * emoji entries (issue #382) ask this way.
 */
export function useOpenRequest(request: number, open: () => void): void {
  const seen = React.useRef(request);
  const onRequest = React.useEffectEvent(open);
  React.useEffect(() => {
    if (request === seen.current) return;
    seen.current = request;
    onRequest();
  }, [request]);
}
