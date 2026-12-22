import {
  compareEmbeddingSpaces,
  EMBEDDING_INDEX_DIMENSIONS,
  embeddingModelSpace,
  type EmbeddingSpace,
  embeddingSpaceFingerprint,
  type EmbeddingSpaceMismatch,
  parseEmbeddingModel,
} from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';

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

/** The space of a model's vectors; `model` in it is the key they are stored under. */
export function embeddingSpaceOf(slug: string): EmbeddingSpace {
  const model = parseEmbeddingModel(slug);
  if (model === null) throw new Error(`"${slug}" names no embedding model that can be indexed`);
  return embeddingModelSpace(model);
}

/**
 * The part of a query that has to be written out rather than bound: the
 * indexes of `document_embedding` are one per length, over the column cast to
 * it, and the planner only uses one when the query says the same words. The
 * length comes from `EMBEDDING_INDEX_DIMENSIONS`, never from a caller.
 */
function lengthOf(dimensions: number): string {
  const known = EMBEDDING_INDEX_DIMENSIONS.find((entry) => entry === dimensions);
  if (known === undefined) throw new Error(`No index for ${String(dimensions)} dimensions`);
  return String(known);
}

/** Cosine distance of a stored vector (`embedding`) to a bound one. */
export function cosineDistance(dimensions: number): (literal: string) => Prisma.Sql {
  const type = Prisma.raw(`vector(${lengthOf(dimensions)})`);
  return (literal) => Prisma.sql`(embedding."embedding"::${type} <=> ${literal}::${type})`;
}

/** Keeps a query to the rows the index for this length covers. */
export function indexedAt(dimensions: number): Prisma.Sql {
  return Prisma.raw(`vector_dims(embedding."embedding") = ${lengthOf(dimensions)}`);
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
