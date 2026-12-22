import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmbeddingClient, MockEmbeddingProvider } from '@exocortex/ai';
import { loadDotEnv } from '@exocortex/config';
import { parseEmbeddingModel } from '@exocortex/contracts';
import {
  cosineDistance,
  countEmbeddingIndexes,
  countPagesWithoutEmbedding,
  createPrismaClient,
  deleteEmbeddingIndex,
  generateOrderKey,
  HybridSearchAdapter,
  indexedAt,
  PostgresSearchAdapter,
  Prisma,
  type PrismaClient,
} from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

/**
 * Two embedding models side by side (issue #154, ADR-146): the hosted one at
 * 1536 dimensions and a local one at 768 in one table, one of them answering,
 * and the change from one to the other in both directions without a new vector.
 */
loadDotEnv();

const HOSTED = 'test/hosted-spaces';
const LOCAL = 'local/embeddinggemma-spaces:1m';
const LOCAL_KEY = parseEmbeddingModel(LOCAL)?.indexKey ?? '';

let prisma: PrismaClient;
let userId: string;
let workspaceId: string;
let options: { model: string; shadowModel: string | null; weight: number };
let search: HybridSearchAdapter;
let asked: string[] = [];
let localWorks = true;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const stamp = Date.now().toString(36);
  const user = await prisma.user.create({
    data: { email: `spaces-${stamp}@example.test`, name: 'Spaces' },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Spaces',
      slug: `spaces-${stamp}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
  const mock = new MockEmbeddingProvider();
  search = new HybridSearchAdapter({
    prisma,
    keyword: new PostgresSearchAdapter(prisma),
    embeddings: createEmbeddingClient({
      openrouter: {
        id: 'hosted',
        embed: (request) => {
          asked.push('hosted');
          return mock.embed(request);
        },
      },
      local: {
        id: 'local',
        embed: async (request) => {
          if (!localWorks) throw new Error('model server is gone');
          asked.push('local');
          return mock.embed(request);
        },
      },
    }),
    options: async () => options,
    logger: createLogger({ name: 'embedding-spaces-test', level: 'silent' }),
  });
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.embeddingIndexSpace.deleteMany({ where: { model: { in: [HOSTED, LOCAL_KEY] } } });
  await prisma.$disconnect();
});

async function page(title: string, plainText: string): Promise<string> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      title,
      orderKey: generateOrderKey(null, null),
      createdById: userId,
      updatedById: userId,
    },
  });
  await search.index({
    documentId: document.id,
    workspaceId,
    title,
    plainText,
    archivedAt: null,
  });
  return document.id;
}

async function rowsOf(documentId: string): Promise<{ model: string; dims: number }[]> {
  return prisma.$queryRaw`
    SELECT "model", vector_dims("embedding")::int AS "dims"
    FROM "document_embedding" WHERE "documentId" = ${documentId} AND "blockId" IS NULL
    ORDER BY "dims"
  `;
}

const find = (query: string) =>
  search.search({ workspaceId, query, limit: 10, includeArchived: false });

describe('two embedding models side by side', () => {
  let sailing: string;

  it('writes both and asks only the active one', async () => {
    options = { model: HOSTED, shadowModel: LOCAL, weight: 0.5 };
    sailing = await page('Segeln', 'Großsegel Fock Ruder Hafen');
    await page('Buchhaltung', 'Rechnung Umsatzsteuer Beleg Konto');
    expect(await rowsOf(sailing)).toEqual([
      { model: LOCAL_KEY, dims: 768 },
      { model: HOSTED, dims: 1536 },
    ]);
    asked = [];
    const hits = await find('Fock Hafen Törn');
    expect(asked).toEqual(['hosted']);
    expect(hits[0]?.documentId).toBe(sailing);
  });

  it('changes over and back without computing a page again', async () => {
    const count = () => prisma.documentEmbedding.count({ where: { documentId: sailing } });
    const before = await count();
    options = { model: LOCAL, shadowModel: HOSTED, weight: 0.5 };
    asked = [];
    expect((await find('Fock Hafen Törn'))[0]?.documentId).toBe(sailing);
    expect(asked).toEqual(['local']);
    const related = await search.findRelated({
      documentId: sailing,
      workspaceId,
      limit: 5,
      minSimilarity: -1,
      includeArchived: false,
    });
    expect(related.state).toBe('ready');
    expect(related.hits).toHaveLength(1);

    options = { model: HOSTED, shadowModel: null, weight: 0.5 };
    expect((await find('Fock Hafen Törn'))[0]?.documentId).toBe(sailing);
    expect(await count()).toBe(before);
  });

  it('keeps the active index current while the other cannot be reached', async () => {
    options = { model: HOSTED, shadowModel: LOCAL, weight: 0.5 };
    localWorks = false;
    const late = await page('Törnplan', 'Wetter Wind Welle');
    localWorks = true;
    expect(await rowsOf(late)).toEqual([{ model: HOSTED, dims: 1536 }]);
    expect(await countPagesWithoutEmbedding(prisma, LOCAL_KEY, [])).toBeGreaterThan(0);
    // Nothing recorded the miss but the absent row, which is what the backfill reads.
    await search.writeEmbeddings(
      [
        {
          documentId: late,
          workspaceId,
          title: 'Törnplan',
          plainText: 'Wetter Wind Welle',
          archivedAt: null,
        },
      ],
      LOCAL,
    );
    expect(await rowsOf(late)).toHaveLength(2);
  });

  it('serves both lengths from their own HNSW index', async () => {
    for (const [key, dims] of [
      [HOSTED, 1536],
      [LOCAL_KEY, 768],
    ] as const) {
      const literal = `[${Array.from({ length: dims }, () => '0.1').join(',')}]`;
      const plan = await prisma.$transaction(async (tx) => {
        // A handful of rows is read faster in a row; what is asked here is
        // whether the index can answer this query at all.
        await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
        await tx.$executeRaw`SET LOCAL enable_sort = off`;
        return tx.$queryRaw<{ 'QUERY PLAN': string }[]>(Prisma.sql`
          EXPLAIN SELECT embedding."documentId" FROM "document_embedding" AS embedding
          WHERE embedding."model" = ${key} AND ${indexedAt(dims)}
          ORDER BY ${cosineDistance(dims)(literal)} LIMIT 10
        `);
      });
      const text = plan.map((line) => line['QUERY PLAN']).join('\n');
      expect(text).toContain(`document_embedding_hnsw_${String(dims)}_idx`);
    }
  });

  it('deletes one index and leaves the other whole', async () => {
    const before = await countEmbeddingIndexes(prisma);
    const local = before.find((entry) => entry.key === LOCAL_KEY);
    const hosted = before.find((entry) => entry.key === HOSTED);
    expect(local).toMatchObject({ dimensions: 768, pages: 3 });
    expect(await deleteEmbeddingIndex(prisma, LOCAL_KEY)).toBe(3);
    const after = await countEmbeddingIndexes(prisma);
    expect(after.find((entry) => entry.key === LOCAL_KEY)).toBeUndefined();
    expect(after.find((entry) => entry.key === HOSTED)).toEqual(hosted);
    expect(await prisma.embeddingIndexSpace.findUnique({ where: { model: LOCAL_KEY } })).toBeNull();
  });
});
