/**
 * The space a set of vectors lives in (issue #406, stage 3; #153 to #155).
 *
 * Two vectors can only be compared when the same model made them, at the same
 * dimension, normalised the same way. A query embedded in one space and
 * compared against documents embedded in another does not fail: it returns
 * neighbours that look plausible and mean nothing, which is the failure that
 * looks exactly like a healthy deployment finding nothing (ADR-020). So every
 * model the index holds vectors for records the space it was written in, and
 * a writer or a reader whose space differs is refused instead of mixed in.
 */

/**
 * Whether the stored vectors have unit length, which is what makes cosine
 * distance and inner product agree. OpenAI-shaped embeddings come unit length
 * and the offline mock normalises its own (`unit`); a provider that returns
 * raw vectors (issue #155) is `none` and is a space of its own.
 */
export const EMBEDDING_NORMALIZATIONS = ['unit', 'none'] as const;
export type EmbeddingNormalization = (typeof EMBEDDING_NORMALIZATIONS)[number];

export interface EmbeddingSpace {
  /** The model slug the vectors are written and read under. */
  model: string;
  dimensions: number;
  normalization: EmbeddingNormalization;
}

/** One string that names a space: equal strings, comparable vectors. */
export function embeddingSpaceFingerprint(space: EmbeddingSpace): string {
  return `${space.model}|${String(space.dimensions)}|${space.normalization}`;
}

/** Why a space may not be used against the vectors the index already holds. */
export type EmbeddingSpaceMismatch = 'dimensions' | 'normalization';

/**
 * Whether `configured` may write to or read from the vectors stored under
 * `indexed`, or why not. `null` for an index that holds nothing for the model
 * yet: the first writer records its space.
 */
export function compareEmbeddingSpaces(
  indexed: EmbeddingSpace | null,
  configured: EmbeddingSpace,
): { compatible: true } | { compatible: false; reason: EmbeddingSpaceMismatch } {
  if (indexed === null) return { compatible: true };
  if (indexed.model !== configured.model) {
    // A different model is a different index, not a conflict: its vectors are
    // stored and read under their own slug.
    return { compatible: true };
  }
  if (indexed.dimensions !== configured.dimensions) {
    return { compatible: false, reason: 'dimensions' };
  }
  if (indexed.normalization !== configured.normalization) {
    return { compatible: false, reason: 'normalization' };
  }
  return { compatible: true };
}
