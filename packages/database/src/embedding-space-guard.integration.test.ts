import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';

import { createPrismaClient, type PrismaClient } from './client';
import { EmbeddingSpaceGuard, EmbeddingSpaceMismatchError } from './embedding-space-guard';

/**
 * One model space per index (issue #406, stage 3): the first writer records
 * the space, and a writer or reader in another space under the same model is
 * refused instead of mixed in.
 */
loadDotEnv();

let prisma: PrismaClient;
const model = `test/embedding-space-${Date.now().toString(36)}`;

beforeAll(() => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
});

afterAll(async () => {
  await prisma.embeddingIndexSpace.deleteMany({ where: { model: { startsWith: model } } });
  await prisma.$disconnect();
});

describe('the space of an embedding index', () => {
  it('records the space of the first writer, fingerprint and all', async () => {
    await new EmbeddingSpaceGuard(prisma).assertWritable({
      model,
      dimensions: 1536,
      normalization: 'unit',
    });
    expect(await prisma.embeddingIndexSpace.findUnique({ where: { model } })).toMatchObject({
      dimensions: 1536,
      normalization: 'unit',
      fingerprint: `${model}|1536|unit`,
    });
  });

  it('refuses a writer and a reader in another space under the same model', async () => {
    const guard = new EmbeddingSpaceGuard(prisma);
    await expect(
      guard.assertWritable({ model, dimensions: 768, normalization: 'unit' }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceMismatchError);
    await expect(
      guard.assertReadable({ model, dimensions: 1536, normalization: 'none' }),
    ).rejects.toMatchObject({ reason: 'normalization' });
    // The recorded space is untouched by the refusal.
    expect(await prisma.embeddingIndexSpace.findUnique({ where: { model } })).toMatchObject({
      dimensions: 1536,
    });
  });

  it('lets another model start an index of its own', async () => {
    await new EmbeddingSpaceGuard(prisma).assertWritable({
      model: `${model}-other`,
      dimensions: 768,
      normalization: 'none',
    });
    expect(
      await prisma.embeddingIndexSpace.findUnique({ where: { model: `${model}-other` } }),
    ).toMatchObject({ dimensions: 768 });
  });

  it('refuses a fingerprint that does not name its own fields', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO "embedding_index_space" ("model", "dimensions", "normalization", "fingerprint")
        VALUES (${`${model}-forged`}, 1536, 'unit', 'something-else')
      `,
    ).rejects.toThrow();
  });
});
