import { z } from 'zod';

import { documentSummarySchema } from './documents';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Favourite pages (issue #309).
 *
 * A person's own list of pages kept at hand, across every workspace they can
 * read. A favourite grants nothing: the list is filtered by the reader's
 * access on every read, so a page whose grant was withdrawn, or that went into
 * the trash, is simply left out rather than reported.
 */
export const favoriteSchema = z.object({
  id: idSchema,
  /** The page, as the tree would describe it. */
  document: documentSummarySchema,
  /** The name of the workspace the page lives in, for orientation only. */
  workspaceName: z.string(),
  /** `share` when the page is reached through a page grant rather than a membership. */
  access: z.enum(['membership', 'share']),
  /** Fractional index among this person's favourites. */
  orderKey: z.string(),
  createdAt: isoDateTimeSchema,
});
export type Favorite = z.infer<typeof favoriteSchema>;

export const favoriteListResponseSchema = z.object({
  favorites: z.array(favoriteSchema),
});
export type FavoriteListResponse = z.infer<typeof favoriteListResponseSchema>;

export const favoriteResponseSchema = z.object({
  favorite: favoriteSchema,
});
export type FavoriteResponse = z.infer<typeof favoriteResponseSchema>;

export const removeFavoriteResponseSchema = z.object({
  /** `false` when the page was no favourite to begin with. */
  removed: z.boolean(),
});
export type RemoveFavoriteResponse = z.infer<typeof removeFavoriteResponseSchema>;

/**
 * Moves one favourite next to another, both named by their page id. Exactly
 * one of the two is given; the favourite lands right after `afterDocumentId`
 * or right before `beforeDocumentId`.
 */
export const reorderFavoriteRequestSchema = z
  .object({
    afterDocumentId: idSchema.optional(),
    beforeDocumentId: idSchema.optional(),
  })
  .refine(
    (value) => (value.afterDocumentId === undefined) !== (value.beforeDocumentId === undefined),
    { message: 'exactly one of afterDocumentId and beforeDocumentId is required' },
  );
export type ReorderFavoriteRequest = z.infer<typeof reorderFavoriteRequestSchema>;
