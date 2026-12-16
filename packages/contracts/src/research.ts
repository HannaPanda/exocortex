import { z } from 'zod';

/**
 * Web research: search the open web, then read one of the pages (issue #26).
 *
 * Two calls rather than one, because they are two different things that fail
 * separately. Search hands back addresses and is cheap; fetching renders a page
 * in a real browser and is the expensive half. A model that only ever gets the
 * merged version cannot decide to read nothing, which is the decision that
 * makes research cost what it should.
 *
 * Both answers carry text this deployment did not write. `ContentOrigin: 'web'`
 * in `./ai-trust` is what the built-in AI's loop does with that.
 */

export const webSearchRequestSchema = z.object({
  query: z.string().trim().min(2).max(500),
  /** Clamped against `ai.webSearchMaxResults`; absent means the setting decides. */
  limit: z.number().int().min(1).max(50).optional(),
  /**
   * SearXNG's `language`, e.g. `de` or `en-US`. Absent searches every language,
   * which is usually what a technical question wants.
   */
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(-[A-Za-z]{2})?$/)
    .optional(),
});
export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>;

export const webSearchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  /** The engine's own snippet, not ours. Empty for engines that ship none. */
  snippet: z.string(),
  /** Which engine found this hit, so a forum post is not read as an index page. */
  engine: z.string(),
});
export type WebSearchResult = z.infer<typeof webSearchResultSchema>;

export const webSearchResponseSchema = z.object({
  query: z.string(),
  results: z.array(webSearchResultSchema),
  /**
   * Engines that did not answer, with the reason they gave.
   *
   * Carried all the way to the caller on purpose: SearXNG scrapes the engines,
   * and from a datacentre address some of them answer with a CAPTCHA. Without
   * this field a throttled engine and a genuinely rare topic look identical.
   */
  unresponsiveEngines: z.array(z.string()),
  tookMs: z.number().int().nonnegative(),
});
export type WebSearchResponse = z.infer<typeof webSearchResponseSchema>;

/**
 * Which browser reads a page (issue #407).
 *
 * `standard` is Steel. `stealth` is the stealth service, a browser that gets
 * past common bot checks, with no profile and no login. `auto`, the default,
 * reads with Steel and asks the stealth service a second time only when Steel
 * got a bot check instead of the page; both attempts count against a run's
 * fetch budget.
 */
export const WEB_FETCH_MODES = ['auto', 'standard', 'stealth'] as const;
export type WebFetchMode = (typeof WEB_FETCH_MODES)[number];

/**
 * What happened about the stealth browser on one fetch, as a word a caller can
 * branch on (issue #407).
 *
 * - `not_needed`: the first answer was the page, or `standard` was asked for.
 * - `used`: the answer came from the stealth browser.
 * - `switched_off`: a bot check was seen, but `ai.webStealthFetchEnabled` is off.
 * - `not_configured`: a bot check was seen, but this deployment runs no service.
 * - `unavailable`: the service did not answer (down, busy, timed out); the
 *   answer is Steel's, and the next fetch may well work.
 * - `failed`: the service answered, but the page did not load there either.
 */
export const WEB_STEALTH_OUTCOMES = [
  'not_needed',
  'used',
  'switched_off',
  'not_configured',
  'unavailable',
  'failed',
] as const;
export type WebStealthOutcome = (typeof WEB_STEALTH_OUTCOMES)[number];

export const webFetchRequestSchema = z.object({
  url: z.string().trim().min(1).max(2_000),
  /** Absent means `auto`. */
  mode: z.enum(WEB_FETCH_MODES).optional(),
  /** Clamped against `ai.webResearchMaxChars`; absent means the setting decides. */
  maxChars: z.number().int().min(500).max(200_000).optional(),
  /** Outgoing links of the page. Off by default: most fetches want the text. */
  includeLinks: z.boolean().default(false),
});
export type WebFetchRequest = z.infer<typeof webFetchRequestSchema>;

export const webFetchLinkSchema = z.object({ url: z.string(), text: z.string() });
export type WebFetchLink = z.infer<typeof webFetchLinkSchema>;

export const webFetchResponseSchema = z.object({
  /** The address that was requested, after normalization. */
  requestedUrl: z.string(),
  /** Where the browser ended up. Differs from the above on every redirect. */
  url: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  statusCode: z.number().int().nullable(),
  /** The page as Markdown, already clamped to `maxChars`. */
  markdown: z.string(),
  /** True when the text was cut. The caller says so rather than pretending. */
  truncated: z.boolean(),
  links: z.array(webFetchLinkSchema),
  tookMs: z.number().int().nonnegative(),
  /** The browser whose answer this is. */
  mode: z.enum(['standard', 'stealth']),
  /** Browser renders this answer cost: 2 when `auto` asked the stealth service too. */
  attempts: z.number().int().min(1).max(2),
  /** The answer still looks like a bot check rather than the page. */
  challenge: z.boolean(),
  stealth: z.enum(WEB_STEALTH_OUTCOMES),
});
export type WebFetchResponse = z.infer<typeof webFetchResponseSchema>;

/**
 * The title of a web page, for a pasted link (issue #322).
 *
 * Not part of web research: no AI switch governs it, nothing is rendered and
 * only the title comes back. The outcome is one of four words and never a
 * network message, so it says nothing about what this host can reach.
 */
export const linkTitleRequestSchema = z.object({
  url: z.string().trim().min(1).max(2_000),
});
export type LinkTitleRequest = z.infer<typeof linkTitleRequestSchema>;

export const LINK_TITLE_OUTCOMES = ['found', 'no_title', 'refused', 'failed'] as const;

export const linkTitleResponseSchema = z.object({
  /** The address as asked for, normalized. */
  url: z.string(),
  /** One line of plain text; `null` unless `outcome` is `found`. */
  title: z.string().nullable(),
  outcome: z.enum(LINK_TITLE_OUTCOMES),
});
export type LinkTitleResponse = z.infer<typeof linkTitleResponseSchema>;
