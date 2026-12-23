import { z } from 'zod';

import { DOCUMENT_ICON_NAME_PREFIX, idSchema, isLucideIconName } from './primitives';

/**
 * Page symbols suggested from the page's own content (issue #351).
 *
 * A suggestion changes nothing: the picker shows the symbols, and only the
 * person's click sets one through the ordinary page update. The call is one
 * short model call, paid and counted like a cover (an `ai_run` of kind
 * `SUGGESTION`, ADR-090).
 */

/** How many symbols one suggestion offers at most. */
export const PAGE_ICON_SUGGESTION_MAX = 8;

/** One grapheme that draws as an emoji: what a page symbol may be besides a Lucide name. */
export function isSingleEmoji(value: string): boolean {
  if (value.length === 0 || value.length > 16) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value)) return false;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let count = 0;
  for (const _segment of segmenter.segment(value)) {
    count += 1;
    if (count > 1) return false;
  }
  return count === 1;
}

/** A suggested symbol: one emoji, or `lucide:<name>` naming an icon Lucide draws. */
export const suggestedPageIconSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) =>
      value.startsWith(DOCUMENT_ICON_NAME_PREFIX)
        ? isLucideIconName(value.slice(DOCUMENT_ICON_NAME_PREFIX.length))
        : isSingleEmoji(value),
    { message: 'Not a page symbol' },
  );

/**
 * Why nothing was suggested. `nothing_to_suggest`: the page has no title and
 * no text to read. `ai_unavailable`: the AI is switched off or no model is
 * configured for the workspace that would pay. `provider_failed`: the model
 * did not answer, or answered no usable symbol. `key_unreadable`: the
 * workspace's own key cannot be read (ADR-091). `own_key_required`:
 * the deployment's key may not pay here and nobody brought one (issue #418).
 * `timed_out`: the worker did not answer in time.
 */
export const pageIconSuggestionFailureSchema = z.enum([
  'nothing_to_suggest',
  'ai_unavailable',
  'provider_failed',
  'key_unreadable',
  'own_key_required',
  'timed_out',
]);
export type PageIconSuggestionFailure = z.infer<typeof pageIconSuggestionFailureSchema>;

/** What the `page-icon-suggestion` job returns. */
export const pageIconSuggestionSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('suggested'),
    icons: z.array(suggestedPageIconSchema).min(1).max(PAGE_ICON_SUGGESTION_MAX),
  }),
  z.object({
    outcome: z.literal('failed'),
    reason: pageIconSuggestionFailureSchema,
  }),
]);
export type PageIconSuggestion = z.infer<typeof pageIconSuggestionSchema>;

/** The answer to `POST /api/documents/:id/icon/suggestions`. */
export const pageIconSuggestionResponseSchema = z.object({
  documentId: idSchema,
  suggestion: pageIconSuggestionSchema,
});
export type PageIconSuggestionResponse = z.infer<typeof pageIconSuggestionResponseSchema>;
