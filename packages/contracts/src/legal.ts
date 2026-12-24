import { z } from 'zod';

import { DEFAULT_LOCALE, type Locale, localeSchema } from './locale';

/**
 * Where the operator's own legal pages are (issue #149).
 *
 * Addresses, never texts: what an imprint or a privacy notice has to say
 * depends on who runs the deployment, and shipping a text would be a claim
 * about somebody else's operation. The address may be any web page, a page
 * shared from this deployment among them.
 */
export const LEGAL_LINK_KINDS = ['imprint', 'privacy', 'terms'] as const;
export type LegalLinkKind = (typeof LEGAL_LINK_KINDS)[number];

/** `https://…`, or a path on this deployment (`/freigabe/…`). Nothing a click could run. */
export function isLegalLinkAddress(value: string): boolean {
  if (value.startsWith('/')) return /^\/[^/\\\s][^\\\s]*$/.test(value);
  if (/\s/.test(value)) return false;
  const url = URL.parse(value);
  return url !== null && url.protocol === 'https:' && url.username === '' && url.password === '';
}

/** A setting's value: such an address, or empty for "no link". */
export const legalLinkSettingSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === '' || isLegalLinkAddress(value), {
    message: 'Must be an https address, a path on this deployment or empty',
  });

/**
 * The same pages in other languages: per interface language the addresses that
 * differ. Empty means this language has no version of that page.
 */
export const legalTranslationSchema = z.object({
  imprint: legalLinkSettingSchema.default(''),
  privacy: legalLinkSettingSchema.default(''),
  terms: legalLinkSettingSchema.default(''),
});
export const legalTranslationsSchema = z.partialRecord(localeSchema, legalTranslationSchema);
export type LegalTranslations = z.infer<typeof legalTranslationsSchema>;

/** The addresses the settings hold: the ordinary ones and those per language. */
export interface LegalAddresses {
  standard: Readonly<Record<LegalLinkKind, string>>;
  translations: LegalTranslations;
}

/**
 * The links for a reader. Their own language's address first. A reader of a
 * language without one gets the English page rather than the ordinary one,
 * which more people can read, except where the interface speaks its default
 * language: that is what the ordinary address is written in.
 */
export function legalLinksFor(
  { standard, translations }: LegalAddresses,
  locale: Locale = DEFAULT_LOCALE,
): LegalLinksResponse['links'] {
  return LEGAL_LINK_KINDS.map((kind) => {
    const own = translations[locale]?.[kind] ?? '';
    const english = locale === DEFAULT_LOCALE ? '' : (translations.en?.[kind] ?? '');
    return { kind, url: own || english || standard[kind] };
  }).filter((link) => link.url !== '');
}

/** `GET /api/legal-links?locale=en`; without a language the default one's links. */
export const legalLinksQuerySchema = z.object({ locale: localeSchema.optional() });
export type LegalLinksQuery = z.infer<typeof legalLinksQuerySchema>;

/** `GET /api/legal-links`: only the links the operator set, in a fixed order. */
export const legalLinksResponseSchema = z.object({
  links: z.array(z.object({ kind: z.enum(LEGAL_LINK_KINDS), url: z.string() })),
});
export type LegalLinksResponse = z.infer<typeof legalLinksResponseSchema>;
