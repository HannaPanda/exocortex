/**
 * The address a URL cell's open button may follow (issue #348).
 *
 * Only http and https leave the page: a cell is free text somebody typed or
 * an agent wrote, and a `javascript:`, `data:` or `file:` value opened from a
 * button would run or read something the person never meant to. A value
 * without any scheme that still looks like a host ("example.org/path",
 * "www.example.org") is what people type into a URL column, so it is opened
 * as https rather than refused. Everything else answers `null` and the cell
 * shows no button; editing the value is unaffected either way.
 */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const BARE_HOST = /^[^\s/:]+\.[^\s/:.]+(?:[/?#]\S*)?$/;

export function openableUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw.length === 0) return null;
  const candidate = SCHEME.test(raw) ? raw : BARE_HOST.test(raw) ? `https://${raw}` : null;
  if (candidate === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.hostname.length === 0) return null;
  return parsed.href;
}
