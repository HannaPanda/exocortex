/**
 * Whether a fetched page is a bot check rather than the page (issue #407).
 *
 * Steel renders what the site sends, and a site behind Cloudflare or a similar
 * service sends a challenge to a browser it does not trust: "Just a moment...",
 * a Turnstile box, or a bare 403. Read as text, that page is worse than an
 * error, because a model summarizes it as though the site had nothing to say.
 *
 * The markers are the words and paths these pages are built from, matched in
 * the title and the first part of the text. A status alone is not enough for a
 * 503, which is also an honest "down for maintenance". For 403 and 429 a short
 * page is: that is what a bot block without words looks like, and the price of
 * being wrong is one more fetch, not a wrong answer.
 */

const MARKERS: readonly RegExp[] = [
  /^\s*just a moment/i,
  /checking (if the site connection is secure|your browser)/i,
  /performing security verification/i,
  /verify(?:ing)? (?:that )?you are (?:a )?human/i,
  /enable javascript and cookies to continue/i,
  /attention required!? \| cloudflare/i,
  /ddos protection by/i,
  /please complete the security check/i,
];

/** Text read for markers. A challenge page is short; an article mentioning one is not. */
const SCAN_CHARS = 4_000;
/** Below this, a 403 or 429 is a refusal rather than a page with an unlucky status. */
const SHORT_PAGE_CHARS = 2_000;

export interface ChallengeCandidate {
  statusCode: number | null;
  title: string | null;
  markdown: string;
}

export function looksLikeBotChallenge(page: ChallengeCandidate): boolean {
  const head = `${page.title ?? ''}\n${page.markdown.slice(0, SCAN_CHARS)}`;
  if (MARKERS.some((marker) => marker.test(head))) return true;
  if (page.statusCode === 403 || page.statusCode === 429) {
    return page.markdown.trim().length < SHORT_PAGE_CHARS;
  }
  return false;
}
