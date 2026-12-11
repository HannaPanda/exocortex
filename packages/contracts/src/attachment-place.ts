/**
 * The address of a place inside a PDF attached to a page (issue #389).
 *
 * A search hit in a long PDF names the page of the PDF its words stand on
 * (issue #387, ADR-112). Opening the hit should land there, not at the top of
 * the eXocortex page with three hundred pages to scroll through, so the page's
 * own address carries the file, the PDF page and the words to light up:
 *
 *   /arbeitsbereich/<ws>/seite/<id>?datei=<attachmentId>&pdfseite=280&treffer=Wort
 *
 * Query parameters rather than a fragment, because the fragment already means
 * a block of the page (`#blockId`, issue #197) and a reload or a copied link
 * should keep both. One place for the names, so the browser that writes the
 * address, the page that reads it and `exo_search`, which hands it to an
 * agent, cannot drift apart.
 *
 * Without a known page there is no address: a hit whose place in the file is
 * unknown opens the page as it always did.
 */

export const ATTACHMENT_PLACE_PARAMS = {
  file: 'datei',
  page: 'pdfseite',
  words: 'treffer',
} as const;

export interface AttachmentPlace {
  attachmentId: string;
  /** 1-based page of the PDF. */
  page: number;
  /** What to light up on that page, or `null` to only open it there. */
  words: string | null;
}

/** The shape every id in this deployment has (`idSchema` allows 8 to 64 characters). */
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** Words longer than this are not a hit anybody looks for on a page. */
const MAX_WORDS = 120;

/**
 * The words a hit's snippet marked first, or `null`.
 *
 * The snippet's `<mark>` is what the full-text search actually matched, which
 * is the word as it stands in the file ("Häuser"), not the query it was
 * stemmed from ("Haus"), and so the form worth looking for on the PDF page.
 */
export function firstMarkedWords(snippet: string): string | null {
  const match = /<mark>([\s\S]*?)<\/mark>/.exec(snippet);
  const words = match?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
  return words.length === 0 ? null : words.slice(0, MAX_WORDS);
}

/**
 * The place a search hit in an attachment opens, or `null` when it opens the
 * page as before: no attachment, or no known page in it.
 */
export function attachmentPlaceOfHit(hit: {
  snippet: string;
  attachment?: { attachmentId: string; page?: number | null } | null;
}): AttachmentPlace | null {
  const page = hit.attachment?.page ?? null;
  if (hit.attachment === undefined || hit.attachment === null || page === null || page < 1) {
    return null;
  }
  return {
    attachmentId: hit.attachment.attachmentId,
    page,
    words: firstMarkedWords(hit.snippet),
  };
}

/** `?datei=…&pdfseite=…[&treffer=…]`, to put behind a page's path. */
export function attachmentPlaceQuery(place: AttachmentPlace): string {
  const params = new URLSearchParams();
  params.set(ATTACHMENT_PLACE_PARAMS.file, place.attachmentId);
  params.set(ATTACHMENT_PLACE_PARAMS.page, String(place.page));
  if (place.words !== null) params.set(ATTACHMENT_PLACE_PARAMS.words, place.words);
  return `?${params.toString()}`;
}

/** The place an address names, or `null` when it names none or names it wrongly. */
export function attachmentPlaceOf(search: Pick<URLSearchParams, 'get'>): AttachmentPlace | null {
  const attachmentId = search.get(ATTACHMENT_PLACE_PARAMS.file);
  const pageText = search.get(ATTACHMENT_PLACE_PARAMS.page);
  if (attachmentId === null || pageText === null || !ID_PATTERN.test(attachmentId)) return null;
  if (!/^[1-9][0-9]{0,6}$/.test(pageText)) return null;
  const words = search.get(ATTACHMENT_PLACE_PARAMS.words)?.replace(/\s+/g, ' ').trim() ?? '';
  return {
    attachmentId,
    page: Number(pageText),
    words: words.length === 0 ? null : words.slice(0, MAX_WORDS),
  };
}
