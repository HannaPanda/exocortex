/** A stretch of plain text, or a web address standing in it. */
export type TextPart =
  { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

/** Only http and https become links; every other scheme stays the text it is. */
const CANDIDATE_PATTERN = /(?<![\p{L}\p{N}_])https?:\/\/[^\s<>"'`]+/giu;

/** What ends a sentence or a quotation around an address rather than the address. */
const TRAILING_PUNCTUATION = /[.,;:!?…*“”„‘’«»‹›]$/u;

const OPENING: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/**
 * The candidate without the prose behind it. A closing bracket belongs to the
 * address when the address opened it (`…/Berlin_(Band)`), and to the sentence
 * otherwise.
 */
function withoutTrailingProse(candidate: string): string {
  let address = candidate;
  for (;;) {
    const last = address.at(-1) ?? '';
    const opening = OPENING[last];
    const closesProse =
      opening !== undefined && address.split(last).length > address.split(opening).length;
    if (!closesProse && !TRAILING_PUNCTUATION.test(address)) return address;
    address = address.slice(0, -1);
  }
}

function hrefOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    // `https://` with nothing usable behind it: text, not an address.
    return null;
  }
}

/**
 * Plain text cut into its web addresses and what stands between them (issue
 * #415). The parts put together are the text again, character for character:
 * nothing is parsed as Markdown and nothing is hidden behind other words.
 */
export function webAddressParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let read = 0;
  for (const match of text.matchAll(CANDIDATE_PATTERN)) {
    const address = withoutTrailingProse(match[0]);
    const href = hrefOf(address);
    if (href === null) continue;
    if (match.index > read) parts.push({ kind: 'text', text: text.slice(read, match.index) });
    parts.push({ kind: 'link', text: address, href });
    read = match.index + address.length;
  }
  if (read < text.length) parts.push({ kind: 'text', text: text.slice(read) });
  return parts;
}
