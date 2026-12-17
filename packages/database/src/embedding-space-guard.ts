import {
  compareEmbeddingSpaces,
  type EmbeddingNormalization,
  type EmbeddingSpace,
  embeddingSpaceFingerprint,
  type EmbeddingSpaceMismatch,
} from '@exocortex/contracts';

import { type PrismaClient } from './client';

/**
 * Holds every embedding index to the space it was written in (issue #406,
 * stage 3; #153 to #155).
 *
 * `embedding_index_space` keeps, per model, the dimension and normalisation
 * its vectors were written with. The first writer records it; a writer in
 * another space under the same model is refused before it pays for a single
 * vector, and a reader in another space answers from full text instead of
 * comparing a query against vectors it cannot be compared with. Rebuilding an
 * index in a new space is a controlled re-indexing under a new model slug,
 * never a quiet mix.
 */

export class EmbeddingSpaceMismatchError extends Error {
  constructor(
    readonly reason: EmbeddingSpaceMismatch,
    readonly indexed: string,
    readonly configured: string,
  ) {
    super(
      `The embedding index for this model was written in another space (${reason}): ` +
        `indexed ${indexed}, configured ${configured}`,
    );
    this.name = 'EmbeddingSpaceMismatchError';
  }
}

/** What a client says about the vectors it makes; the model comes per call. */
export interface EmbeddingSpaceSource {
  readonly dimensions: number;
  readonly normalization?: EmbeddingNormalization;
}

export function embeddingSpaceOf(client: EmbeddingSpaceSource, model: string): EmbeddingSpace {
  return {
    model,
    dimensions: client.dimensions,
    normalization: client.normalization ?? 'unit',
  };
}

export class EmbeddingSpaceGuard {
  /** Fingerprints already checked in this process. A recorded space never changes. */
  private readonly checked = new Set<string>();

  constructor(private readonly prisma: PrismaClient) {}

  /** Records the space on the first write; throws when the index holds another. */
  async assertWritable(space: EmbeddingSpace): Promise<void> {
    const fingerprint = embeddingSpaceFingerprint(space);
    if (this.checked.has(fingerprint)) return;
    await this.prisma.$executeRaw`
      INSERT INTO "embedding_index_space" ("model", "dimensions", "normalization", "fingerprint")
      VALUES (${space.model}, ${space.dimensions}, ${space.normalization}, ${fingerprint})
      ON CONFLICT ("model") DO NOTHING
    `;
    await this.assertReadable(space);
  }

  /** Throws when the index holds vectors of this model in another space. */
  async assertReadable(space: EmbeddingSpace): Promise<void> {
    const fingerprint = embeddingSpaceFingerprint(space);
    if (this.checked.has(fingerprint)) return;
    const row = await this.prisma.embeddingIndexSpace.findUnique({
      where: { model: space.model },
      select: { model: true, dimensions: true, normalization: true, fingerprint: true },
    });
    const indexed: EmbeddingSpace | null =
      row === null
        ? null
        : {
            model: row.model,
            dimensions: row.dimensions,
            normalization: row.normalization === 'none' ? 'none' : 'unit',
          };
    const comparison = compareEmbeddingSpaces(indexed, space);
    if (!comparison.compatible) {
      throw new EmbeddingSpaceMismatchError(comparison.reason, row?.fingerprint ?? '', fingerprint);
    }
    // Nothing recorded yet is readable (there is nothing to mix with), but not
    // remembered: the first writer still has to record its space.
    if (row !== null) this.checked.add(fingerprint);
  }
}
