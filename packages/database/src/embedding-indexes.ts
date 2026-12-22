import { Prisma, type PrismaClient } from './client';

/**
 * A page that is owed a vector: everything indexed, except a database row
 * with nothing but its title (issue #221). `index` is the alias of
 * `document_search_index` in the query around it.
 */
export const OWED_AN_EMBEDDING: Prisma.Sql = Prisma.sql`NOT (
  btrim(index."plainText") = ''
  AND EXISTS (
    SELECT 1
    FROM "document" AS row
    JOIN "document" AS parent ON parent."id" = row."parentId"
    WHERE row."id" = index."documentId"
      AND parent."type" = 'COLLECTION'
  )
)`;

export interface EmbeddingIndexCounts {
  key: string;
  dimensions: number | null;
  pages: number;
  passages: number;
  lastWrittenAt: Date | null;
}

/** What is stored, per model. */
export async function countEmbeddingIndexes(prisma: PrismaClient): Promise<EmbeddingIndexCounts[]> {
  return prisma.$queryRaw<EmbeddingIndexCounts[]>`
    SELECT
      embedding."model"                                              AS "key",
      min(vector_dims(embedding."embedding"))::int                   AS "dimensions",
      (count(*) FILTER (WHERE embedding."blockId" IS NULL))::int     AS "pages",
      (count(*) FILTER (WHERE embedding."blockId" IS NOT NULL))::int AS "passages",
      max(embedding."createdAt")                                     AS "lastWrittenAt"
    FROM "document_embedding" AS embedding
    GROUP BY embedding."model"
    ORDER BY embedding."model"
  `;
}

/** Keeps a query over `index` to the pages outside these workspaces. */
export function outsideWorkspaces(workspaceIds: readonly string[]): Prisma.Sql {
  return workspaceIds.length === 0
    ? Prisma.empty
    : Prisma.sql`AND index."workspaceId" NOT IN (${Prisma.join([...workspaceIds])})`;
}

/**
 * Pages owed a vector that have none under this key. `refusing` are the
 * workspaces whose pages the model's provider may not see: they never get
 * one, so counting them would leave an index incomplete for ever.
 */
export async function countPagesWithoutEmbedding(
  prisma: PrismaClient,
  key: string,
  refusing: readonly string[],
): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS "count"
    FROM "document_search_index" AS index
    WHERE NOT EXISTS (
        SELECT 1 FROM "document_embedding" AS embedding
        WHERE embedding."documentId" = index."documentId"
          AND embedding."blockId" IS NULL
          AND embedding."model" = ${key}
      )
      AND ${OWED_AN_EMBEDDING}
      ${outsideWorkspaces(refusing)}
  `;
  return row?.count ?? 0;
}

const DELETE_BATCH = 2_000;

/**
 * Deletes one index, in batches so no statement holds its rows for long, and
 * the record of its space after the last vector: a new index under the same
 * key starts clean.
 */
export async function deleteEmbeddingIndex(prisma: PrismaClient, key: string): Promise<number> {
  let deleted = 0;
  for (;;) {
    const batch = await prisma.$executeRaw`
      DELETE FROM "document_embedding"
      WHERE "id" IN (
        SELECT "id" FROM "document_embedding" WHERE "model" = ${key} LIMIT ${DELETE_BATCH}
      )
    `;
    deleted += batch;
    if (batch < DELETE_BATCH) break;
  }
  await prisma.embeddingIndexSpace.deleteMany({ where: { model: key } });
  return deleted;
}
