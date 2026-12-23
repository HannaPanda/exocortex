import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * The short AI answer beside a search (issue #298).
 *
 * A person who switched it on in the search area gets, beside the hits, a few
 * sentences answering the words they typed, read out of their own pages. The
 * API compiles the passages as that person (the context compiler, ADR-061:
 * a page's own text, never attachment text); the worker asks one model
 * without tools and records one `ai_run` of kind `SUGGESTION`, so it is paid
 * and counted like a page symbol suggestion (ADR-090). Nothing is stored
 * beyond that row, and nothing can be written: the call has no tools, and the
 * passages reach the model fenced as data.
 */

/** How many pages one answer may read from. */
export const SEARCH_ANSWER_MAX_SOURCES = 6;
/** How many characters of passages one answer may read. */
export const SEARCH_ANSWER_MAX_CHARS = 6_000;
/** How long an answer may be, in characters, after the model is done. */
export const SEARCH_ANSWER_TEXT_MAX = 1_200;

export const searchAnswerRequestSchema = z.object({
  q: z.string().trim().min(1).max(200),
});
export type SearchAnswerRequest = z.infer<typeof searchAnswerRequestSchema>;

/** A page the answer read, numbered as the answer cites it (`[1]`). */
export const searchAnswerSourceSchema = z.object({
  number: z.number().int().min(1).max(SEARCH_ANSWER_MAX_SOURCES),
  documentId: idSchema,
  title: z.string(),
});
export type SearchAnswerSource = z.infer<typeof searchAnswerSourceSchema>;

/**
 * Why there is no answer. `nothing_found`: no page bears on the words, so no
 * model was asked and nothing was paid. `ai_unavailable`: the AI is switched
 * off or no model is configured for the workspace. `provider_failed`: the
 * model did not answer, or answered nothing. `key_unreadable`: the
 * workspace's own key cannot be read (ADR-091). `own_key_required`:
 * the deployment's key may not pay here and nobody brought one (issue #418).
 * `timed_out`: the worker did not answer in time.
 */
export const searchAnswerFailureSchema = z.enum([
  'nothing_found',
  'ai_unavailable',
  'provider_failed',
  'key_unreadable',
  'own_key_required',
  'timed_out',
]);
export type SearchAnswerFailure = z.infer<typeof searchAnswerFailureSchema>;

/** What the `search-answer` job returns. */
export const searchAnswerSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('answered'),
    /** Plain text with `[n]` citations; never rendered as Markdown. */
    text: z.string().min(1).max(SEARCH_ANSWER_TEXT_MAX),
    /** Every page the model was shown, in citation order. */
    sources: z.array(searchAnswerSourceSchema).min(1).max(SEARCH_ANSWER_MAX_SOURCES),
  }),
  z.object({
    outcome: z.literal('failed'),
    reason: searchAnswerFailureSchema,
  }),
]);
export type SearchAnswer = z.infer<typeof searchAnswerSchema>;

/** The answer to `POST /api/workspaces/:workspaceId/search/answer`. */
export const searchAnswerResponseSchema = z.object({
  workspaceId: idSchema,
  query: z.string(),
  answer: searchAnswerSchema,
});
export type SearchAnswerResponse = z.infer<typeof searchAnswerResponseSchema>;
