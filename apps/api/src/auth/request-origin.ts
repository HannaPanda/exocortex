/**
 * Where a write that rides on a session cookie came from.
 *
 * A cookie travels with every request a page can provoke, so a write it
 * authenticates has to show that the page was ours. `SameSite=Lax` keeps the
 * cookie off a request another site starts, but not off one started by a page
 * of the same site on another origin, and it says nothing at all about a
 * request without a browser in front of it. So `SessionGuard` asks this for
 * every request it accepts on a cookie: a method that changes something is
 * refused unless its `Origin` is one of the deployment's own, or, where a
 * browser sent no `Origin`, unless `Sec-Fetch-Site` does not name another
 * origin. A request with neither header is no browser's request and carries
 * no ambient risk; the server-side renderer and the test clients send that.
 *
 * Bearer credentials are not asked: nothing ambient carries them, and a page
 * of another origin can only attach one after a CORS preflight this API
 * refuses. Better Auth's own routes make the same check themselves against
 * the same origins.
 */

/** Methods that change nothing, by the HTTP contract this API keeps. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The origins of the deployment's own addresses, the ones CORS and Better Auth trust. */
export function trustedOrigins(addresses: readonly string[]): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const address of addresses) {
    try {
      origins.add(new URL(address).origin);
    } catch {
      // A malformed address is refused by the environment schema long before
      // this runs; ignoring it here only keeps it out of the set.
    }
  }
  return origins;
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `null` when the request may go on, otherwise why it may not, for the log.
 * Header names are lower case, as Node delivers them.
 */
export function refusedCrossOriginWrite(
  method: string,
  headers: Record<string, string | string[] | undefined>,
  trusted: ReadonlySet<string>,
): 'origin' | 'fetch-site' | null {
  if (SAFE_METHODS.has(method.toUpperCase())) return null;
  const origin = single(headers.origin);
  if (origin !== undefined) return trusted.has(origin) ? null : 'origin';
  const site = single(headers['sec-fetch-site']);
  if (site === 'cross-site' || site === 'same-site') return 'fetch-site';
  return null;
}
