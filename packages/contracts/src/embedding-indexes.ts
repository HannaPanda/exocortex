import { z } from 'zod';

/**
 * The semantic indexes a deployment holds, one per embedding model (ADR-146):
 * the one search answers from, the one being built beside it, and the ones
 * nothing writes any more.
 */
export const embeddingIndexRoleSchema = z.enum(['active', 'shadow', 'retired']);
export type EmbeddingIndexRole = z.infer<typeof embeddingIndexRoleSchema>;

export const embeddingIndexSchema = z.object({
  /** What its vectors are stored under; for a hosted model its slug. */
  key: z.string(),
  role: embeddingIndexRoleSchema,
  /** The slug the setting names; null for a retired index. */
  model: z.string().nullable(),
  dimensions: z.number().int().nullable(),
  /** Pages with a vector of their own. */
  pages: z.number().int(),
  passages: z.number().int(),
  /** Pages that should have a vector and have none; null for a retired index. */
  missingPages: z.number().int().nullable(),
  lastWrittenAt: z.iso.datetime().nullable(),
});
export type EmbeddingIndex = z.infer<typeof embeddingIndexSchema>;

export const embeddingIndexListResponseSchema = z.object({
  semanticEnabled: z.boolean(),
  /** Whether this deployment has a server for `local/…` models. */
  localServer: z.boolean(),
  indexes: z.array(embeddingIndexSchema),
});
export type EmbeddingIndexListResponse = z.infer<typeof embeddingIndexListResponseSchema>;

export const embeddingIndexDeleteQuerySchema = z.object({ key: z.string().trim().min(1).max(200) });
export type EmbeddingIndexDeleteQuery = z.infer<typeof embeddingIndexDeleteQuerySchema>;

export const embeddingIndexDeleteResponseSchema = z.object({
  key: z.string(),
  deletedVectors: z.number().int(),
});
export type EmbeddingIndexDeleteResponse = z.infer<typeof embeddingIndexDeleteResponseSchema>;
