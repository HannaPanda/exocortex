import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * A page's cover: the crop of a picture, the gallery (issue #335), a picture
 * from an address and the AI drawing one. Split from `documents.ts`; the
 * package index exports both.
 */

/**
 * Vertical crop of the cover image, in percent of its height: 0 shows the top
 * edge, 100 the bottom, 50 the middle. The cover is always full width at a
 * fixed height, so this is the only framing decision a page offers.
 */
export const coverPositionSchema = z.number().min(0).max(100);

/**
 * The cover gallery (issue #335): quiet colours and gradients a page can wear
 * instead of a picture. A page stores only the name; what it looks like is
 * drawn from the design tokens in the browser, so a cover from the gallery
 * follows the theme and costs no file. A page has a picture or a gallery
 * cover, never both: setting one clears the other.
 */
export const DOCUMENT_COVER_PRESETS = [
  'gray',
  'brown',
  'green',
  'blue',
  'purple',
  'sunrise',
  'lagoon',
  'dusk',
] as const;
export const documentCoverPresetSchema = z.enum(DOCUMENT_COVER_PRESETS);
export type DocumentCoverPreset = z.infer<typeof documentCoverPresetSchema>;

/**
 * A cover picture from an address on the web (issue #335). The API fetches it
 * through the same address check as every other import (#212) and keeps it
 * only when it is an image.
 */
export const documentCoverFromUrlRequestSchema = z.object({
  url: z.string().url().max(2048),
});
export type DocumentCoverFromUrlRequest = z.infer<typeof documentCoverFromUrlRequestSchema>;

/**
 * Asking the AI to draw a cover.
 *
 * Answered before the picture exists: drawing takes tens of seconds, so the
 * request only enqueues the work and the page learns the outcome from the
 * `document.cover.generated` event.
 */
export const generateDocumentCoverRequestSchema = z
  .object({
    /** What to draw. May stay empty when the page's own context is asked for. */
    prompt: z.string().trim().max(1_000).default(''),
    /**
     * Whether the picture may also be drawn from the page itself (issue #224):
     * its title, its headings as topics and its summary or opening, cut short.
     * Off unless chosen, because it sends page text to the image model.
     */
    pageContext: z.boolean().default(false),
  })
  .refine((value) => value.pageContext || value.prompt.length >= 3, {
    message: 'A prompt of at least three characters, or the page context, is required.',
    path: ['prompt'],
  });
export type GenerateDocumentCoverRequest = z.infer<typeof generateDocumentCoverRequestSchema>;

/** What of the page went to the image model, so a caller can see it (issue #224). */
export const documentCoverContextSchema = z.object({
  /** The page title the prompt named. */
  title: z.string(),
  /** The headings handed over as the page's main topics, at most ten. */
  topics: z.array(z.string()),
  /** Where the sentence about the page came from: its digest summary, its opening, or nothing. */
  source: z.enum(['summary', 'opening', 'none']),
});
export type DocumentCoverContext = z.infer<typeof documentCoverContextSchema>;

export const generateDocumentCoverResponseSchema = z.object({
  status: z.literal('pending'),
  documentId: idSchema,
  /** `null` unless the page context was asked for. */
  pageContext: documentCoverContextSchema.nullable().default(null),
});
export type GenerateDocumentCoverResponse = z.infer<typeof generateDocumentCoverResponseSchema>;
