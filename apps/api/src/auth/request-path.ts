/**
 * The path a request was routed by, for every decision this API makes by path
 * (issue #420).
 *
 * The router decodes a path before it matches it, and the reverse proxy hands
 * the path on as the caller spelled it, so the raw `request.url` and the route
 * that answers can name the same handler in two different spellings. A check
 * that reads the raw string and a router that reads the decoded one then
 * disagree about which route a request is, and every such check is only as
 * strong as the spelling the caller chose. So a decision is made on what the
 * router matched: the route's own pattern with the values it extracted put
 * back in, which is one spelling per handler, whatever came over the wire.
 *
 * A request no route matched has no pattern; its path is then decoded in full,
 * which can only make a path-based check stricter, never looser.
 */
export interface RoutedRequest {
  url: string;
  /** Fastify's view of the matched route; absent in a test that builds a bare object. */
  routeOptions?: { url?: string };
  params?: unknown;
}

/** One path segment of a route pattern: a named parameter or the wildcard. */
const PATTERN_PARAMETER = /:([A-Za-z0-9_]+)|\*/gu;

export function routedPathOf(request: RoutedRequest): string {
  const pattern = request.routeOptions?.url;
  if (pattern !== undefined && pattern.length > 0) {
    const params = isRecord(request.params) ? request.params : {};
    return pattern.replace(PATTERN_PARAMETER, (match, name: string | undefined) => {
      const value = params[name ?? '*'];
      if (typeof value !== 'string') return match;
      // A named parameter was one segment to the router, so it is encoded
      // again and stays one. The wildcard stands for the rest of the path,
      // separators included: the CORS preflight route `*` carries all of it.
      return name === undefined ? value : encodeURIComponent(value);
    });
  }
  return decodedPathOf(request.url);
}

/** The path without its query, every escape decoded; the raw path when it does not decode. */
export function decodedPathOf(url: string): string {
  const end = url.search(/[?#]/u);
  const path = end === -1 ? url : url.slice(0, end);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
