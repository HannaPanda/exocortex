import { createGuardedFetch, type GuardedFetch, RefusedAddressError } from './guarded-fetch';

/**
 * The title of a web page, for a link somebody pasted (issue #322).
 *
 * A pasted address is written as itself first; this is what the editor asks
 * afterwards, so the address can be shown with the words its page gives
 * itself. It is the smallest read of a foreign page this repository makes,
 * and it is small on purpose:
 *
 * - **One plain GET through `createGuardedFetch`.** Not the Steel browser of
 *   ADR-033: no script runs, no page is rendered, and the address dialled is
 *   the address judged (`publicOnlyLookup`, issue #178), so a name that
 *   answers privately gets nowhere. A literal private address is refused
 *   before a socket opens.
 * - **Redirects are followed here, one hop at a time**, each through the same
 *   guard, so `http://` to `https://` and `example.org` to `www.example.org`
 *   work, and a redirect into the host's own network is refused like any
 *   other private address.
 * - **Only the head is read.** At most `maxBytes`, and reading stops at
 *   `</head>` or `<body`; one deadline covers every hop and the body.
 * - **Only the title comes back**, cleaned to one line of plain text. What
 *   went wrong is one of four words, never a resolved address or a message
 *   from the network layer, so the answer cannot be used to map what this
 *   host can reach.
 */

export type LinkTitleOutcome = 'found' | 'no_title' | 'refused' | 'failed';

export interface LinkTitleResult {
  /** The address as asked for, normalized. */
  url: string;
  /** One line of plain text, or `null` when the page gave none we could read. */
  title: string | null;
  /**
   * `found`, or why not: `no_title` (the page answered without one, or is no
   * HTML), `refused` (not a public http(s) address, or a redirect left the
   * public internet), `failed` (no answer in time, an error status, a broken
   * connection).
   */
  outcome: LinkTitleOutcome;
}

export interface LinkTitleOptions {
  /** One deadline for the whole read, redirects included. */
  timeoutMs?: number;
  maxRedirects?: number;
  /** How much of the document is read at most while looking for its head. */
  maxBytes?: number;
  /** Only for tests: the fetch every hop goes through. */
  fetch?: GuardedFetch;
}

export const LINK_TITLE_TIMEOUT_MS = 5_000;
export const LINK_TITLE_MAX_CHARS = 300;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 256 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const REQUEST_HEADERS = {
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  // A generic client name; the page learns nothing about who pasted it.
  'user-agent': 'Mozilla/5.0 (compatible; LinkTitle/1.0)',
};

export async function readLinkTitle(
  address: string,
  options: LinkTitleOptions = {},
): Promise<LinkTitleResult> {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return { url: address.trim(), title: null, outcome: 'refused' };
  }
  const requested = url.toString();
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { url: requested, title: null, outcome: 'refused' };
  }

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const fetcher =
    options.fetch ??
    // A little above `maxBytes`: the read below stops on its own; this is
    // the guard against a chunk far larger than asked for.
    createGuardedFetch({ maxResponseBytes: maxBytes * 2, allowHttp: true });
  const signal = AbortSignal.timeout(options.timeoutMs ?? LINK_TITLE_TIMEOUT_MS);
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await fetcher(url, { method: 'GET', headers: REQUEST_HEADERS, signal });
      const answer = await readAnswer(response, url, maxBytes);
      if (answer instanceof URL) {
        url = answer;
        continue;
      }
      return { url: requested, ...answer };
    }
    return { url: requested, title: null, outcome: 'failed' };
  } catch (error) {
    return {
      url: requested,
      title: null,
      outcome: error instanceof RefusedAddressError ? 'refused' : 'failed',
    };
  }
}

/** One hop's answer: where a redirect points, or the title and why there is none. */
async function readAnswer(
  response: Response,
  from: URL,
  maxBytes: number,
): Promise<URL | Omit<LinkTitleResult, 'url'>> {
  if (REDIRECT_STATUSES.has(response.status)) {
    await response.body?.cancel();
    const location = response.headers.get('location');
    return location === null ? { title: null, outcome: 'failed' } : new URL(location, from);
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel();
    return { title: null, outcome: 'failed' };
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!/\b(text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
    await response.body?.cancel();
    return { title: null, outcome: 'no_title' };
  }
  const head = await readHead(response, maxBytes);
  const title = extractHtmlTitle(decodeHtml(head, contentType));
  return { title, outcome: title === null ? 'no_title' : 'found' };
}

/** The document's bytes up to its head's end, or `maxBytes`, whichever is first. */
async function readHead(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  // Latin-1 keeps one character per byte, so the markers are found whatever
  // the charset turns out to be.
  let seen = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.byteLength;
    seen += Buffer.from(value).toString('latin1').toLowerCase();
    if (length >= maxBytes || seen.includes('</head>') || seen.includes('<body')) {
      await reader.cancel();
      break;
    }
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

/** The charset the header names, else the one a `<meta>` names, else UTF-8. */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  const head = Buffer.from(bytes.subarray(0, 4096)).toString('latin1');
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  for (const label of [fromHeader, fromMeta, 'utf-8']) {
    if (label === undefined) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // An unknown label: try the next source.
    }
  }
  return new TextDecoder().decode(bytes);
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  eacute: 'é',
  egrave: 'è',
  aacute: 'á',
  agrave: 'à',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[name] ?? whole;
  });
}

/**
 * One line of plain text: entities decoded, no control or direction
 * characters (a title must not turn the sentence around it), whitespace
 * folded, cut at `LINK_TITLE_MAX_CHARS`.
 */
export function cleanTitle(raw: string): string | null {
  const text = decodeEntities(raw.replace(/<[^>]*>/g, ''))
    .replace(/[\p{Cc}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length === 0) return null;
  // By grapheme, so the cut never splits an emoji or a letter from its accent.
  const graphemes = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    (part) => part.segment,
  );
  return graphemes.length <= LINK_TITLE_MAX_CHARS
    ? text
    : `${graphemes
        .slice(0, LINK_TITLE_MAX_CHARS - 1)
        .join('')
        .trimEnd()}…`;
}

function metaContent(html: string, names: readonly string[]): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = /\b(?:property|name)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase();
    if (key === undefined || !names.includes(key)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = content?.[1] ?? content?.[2] ?? content?.[3];
    if (value !== undefined) return value;
  }
  return null;
}

/**
 * The page's `<title>`, else its `og:title` or `twitter:title`.
 *
 * `<title>` first because it is what the page calls itself in a tab and a
 * bookmark, which is the name a reader recognizes. Only the head is looked
 * at: a `<title>` inside an inline SVG further down names a picture.
 */
export function extractHtmlTitle(html: string): string | null {
  const bodyAt = html.search(/<body\b/i);
  const head = bodyAt === -1 ? html : html.slice(0, bodyAt);
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  const fromTitle = title === undefined ? null : cleanTitle(title);
  if (fromTitle !== null) return fromTitle;
  const fromMeta = metaContent(head, ['og:title', 'twitter:title']);
  return fromMeta === null ? null : cleanTitle(fromMeta);
}
