import { z } from 'zod';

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

/** `GET /api/legal-links`: only the links the operator set, in a fixed order. */
export const legalLinksResponseSchema = z.object({
  links: z.array(z.object({ kind: z.enum(LEGAL_LINK_KINDS), url: z.string() })),
});
export type LegalLinksResponse = z.infer<typeof legalLinksResponseSchema>;
