/**
 * The address of a page in this deployment, read back out of text (issue #276).
 *
 * "Link kopieren" puts an address on the clipboard. Pasted into a page it should
 * become a page reference, pasted into the AI chat the run should know which
 * page it means, and an agent handed one should be able to read it. All three
 * ask the same question -- is this one of our own pages, and which -- so it is
 * answered once, here, without a DOM, a route table or a database.
 *
 * Only addresses of this deployment count: an absolute URL on another origin
 * is somebody else's page, whatever its path looks like. A path without an
 * origin (`/arbeitsbereich/…`) is ours by construction.
 *
 * What the address says is a hint, never a grant: whoever acts on it still
 * asks the API, as the reader, whether the page may be read.
 */

/** Which of the browser's doors the address is. */
export type DocumentAddressView = 'page' | 'project' | 'shared';

export interface DocumentAddress {
  documentId: string;
  /** The workspace the path names; `null` for `/geteilt/<id>`, which names none. */
  workspaceId: string | null;
  view: DocumentAddressView;
  /** The block a `#fragment` points at (a section or block link), or `null`. */
  blockId: string | null;
  /** The address as an in-app path, without origin, query or fragment. */
  path: string;
}

/** A found address, with the text it was found as. */
export interface FoundDocumentAddress extends DocumentAddress {
  /** Exactly as it stood in the text, so it can be named back. */
  text: string;
}

/** The shape every id in this deployment has (`idSchema` allows 8 to 64 characters). */
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** `isValidBlockId` in `@exocortex/editor`, repeated because contracts depends on nothing. */
const BLOCK_ID_PATTERN = /^[a-z0-9]{8,32}$/;

/** A placeholder origin to parse a bare path against; never compared with anything. */
const PATH_BASE = 'http://path.invalid';

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    // Not an absolute URL: there is no origin to compare with.
    return null;
  }
}

function fromPath(pathname: string, hash: string): DocumentAddress | null {
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  const blockId = BLOCK_ID_PATTERN.test(fragment) ? fragment : null;

  if (segments.length === 2 && segments[0] === 'geteilt') {
    const documentId = segments[1] ?? '';
    if (!ID_PATTERN.test(documentId)) return null;
    return {
      documentId,
      workspaceId: null,
      view: 'shared',
      blockId,
      path: `/geteilt/${documentId}`,
    };
  }
  if (segments.length === 4 && segments[0] === 'arbeitsbereich') {
    const [, workspaceId = '', segment, documentId = ''] = segments;
    if (segment !== 'seite' && segment !== 'projekt') return null;
    if (!ID_PATTERN.test(workspaceId) || !ID_PATTERN.test(documentId)) return null;
    return {
      documentId,
      workspaceId,
      view: segment === 'seite' ? 'page' : 'project',
      blockId,
      path: `/arbeitsbereich/${workspaceId}/${segment}/${documentId}`,
    };
  }
  return null;
}

/**
 * The page `value` addresses, or `null` when it is not one of this
 * deployment's page addresses.
 *
 * @param value an absolute URL or an in-app path, surrounding whitespace allowed
 * @param appOrigin this deployment's origin (`https://exocortex.app`); an
 *   absolute URL counts only on it. `null` accepts in-app paths alone.
 */
export function parseDocumentAddress(
  value: string,
  appOrigin: string | null,
): DocumentAddress | null {
  const trimmed = value.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;

  let url: URL;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    url = new URL(trimmed, PATH_BASE);
  } else {
    const own = appOrigin === null ? null : originOf(appOrigin);
    const origin = originOf(trimmed);
    if (own === null || origin === null || origin !== own) return null;
    url = new URL(trimmed);
  }
  return fromPath(url.pathname, url.hash);
}

/** An absolute URL, or an in-app path standing on its own. */
const CANDIDATE_PATTERN =
  /https?:\/\/[^\s<>"'`]+|(?<![\w/.])\/(?:arbeitsbereich|geteilt)\/[^\s<>"'`]+/g;

/** Sentence punctuation that ends a URL in prose rather than belonging to it. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}*_]+$/;

/**
 * Every page address in a piece of prose, in order, each document once.
 *
 * For a chat message: the person pasted an address between their words, maybe
 * inside a Markdown link or followed by a full stop. Stops after `limit`, so a
 * message that is a list of a hundred links does not become a hundred lookups.
 */
export function findDocumentAddresses(
  text: string,
  appOrigin: string | null,
  limit = 10,
): FoundDocumentAddress[] {
  const found: FoundDocumentAddress[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(CANDIDATE_PATTERN)) {
    if (found.length >= limit) break;
    const candidate = match[0].replace(TRAILING_PUNCTUATION, '');
    const address = parseDocumentAddress(candidate, appOrigin);
    if (address === null) continue;
    const key = `${address.documentId}#${address.blockId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ ...address, text: candidate });
  }
  return found;
}
