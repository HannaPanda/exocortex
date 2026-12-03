/**
 * Opening an address outside the application (issue #352).
 *
 * Every link that leaves eXocortex asks the browser for a new browsing
 * context: an anchor with `target="_blank"` or a `window.open`. Firefox for
 * Android does not answer that request inside an installed web app: the app
 * runs in its own activity, which has no tabs to put the new context in, and
 * the tap does nothing at all (Mozilla tracks the symptom for PDFs as bug
 * 1842558). Navigating the app's own window does work there: Firefox shows an
 * address outside the app's scope with its own bar, and the back gesture
 * returns to the app.
 *
 * So only that one combination, Firefox on Android displayed as an installed
 * app, follows such a link in the same window. Everywhere else a new tab stays
 * what it was, including Chrome's installed apps, which open it in a custom
 * tab.
 */

/** The display modes a manifest's `display` can put an installed app in. */
const INSTALLED_DISPLAY_MODES = ['standalone', 'fullscreen', 'minimal-ui'] as const;

/**
 * Whether a browser with this user agent, displayed this way, silently drops
 * a request for a new browsing context. Pure, so the decision is testable
 * without a phone.
 */
export function dropsNewBrowsingContexts(userAgent: string, installed: boolean): boolean {
  if (!installed) return false;
  // Firefox for Android: "Mozilla/5.0 (Android 15; Mobile; rv:140.0)
  // Gecko/140.0 Firefox/140.0". Other Gecko browsers on Android (Fennec
  // forks) share the engine and the activity model, so the engine decides.
  return /Android/.test(userAgent) && /Gecko\/[\d.]+ .*Firefox\//.test(userAgent);
}

/** Whether this page is displayed as an installed app right now. */
function displayedAsInstalledApp(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return INSTALLED_DISPLAY_MODES.some(
    (mode) => window.matchMedia(`(display-mode: ${mode})`).matches,
  );
}

/** {@link dropsNewBrowsingContexts} for the browser this runs in. */
export function newTabsAreDropped(): boolean {
  if (typeof window === 'undefined') return false;
  return dropsNewBrowsingContexts(window.navigator.userAgent, displayedAsInstalledApp());
}

/**
 * `window.open(url, '_blank', features)`, or the same window where a new tab
 * would be dropped. The features default to what an external address gets:
 * no opener, no referrer.
 */
export function openInNewTab(url: string, features = 'noopener,noreferrer'): void {
  if (newTabsAreDropped()) {
    window.location.assign(url);
    return;
  }
  window.open(url, '_blank', features);
}

/**
 * The document-wide half: a plain click on any anchor that asks for a new
 * tab, which nothing handled before it reached the document, is followed in
 * the same window instead. Anchors inside a page being written are left
 * alone, because a contenteditable never follows a link on its own and a tap
 * there places the caret (issue #293); a download needs no new context.
 *
 * Returns whether it took the click over.
 */
export function followDroppedNewTabClick(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const element = event.target instanceof Element ? event.target : null;
  const anchor = element?.closest<HTMLAnchorElement>('a[href][target="_blank"]') ?? null;
  if (anchor === null || anchor.hasAttribute('download') || anchor.isContentEditable) {
    return false;
  }
  if (!newTabsAreDropped()) return false;
  event.preventDefault();
  window.location.assign(anchor.href);
  return true;
}
