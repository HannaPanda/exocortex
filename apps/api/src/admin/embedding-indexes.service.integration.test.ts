import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadApiEnv } from '@exocortex/config';
import { type Settings, settingsSchema } from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { type SettingsService } from '../platform/settings.service';

import { EmbeddingIndexesService } from './embedding-indexes.service';

/** The report over the indexes and the one deletion there is (ADR-146). */
const env = loadApiEnv();
const ACTIVE = 'test/report-active';
const SHADOW = 'local/embeddinggemma-report:1m@256';
const SHADOW_KEY = `${SHADOW}+gemma-v1`;
const RETIRED = 'test/report-retired';

let prisma: PrismaClient;
let userId: string;
let workspaceId: string;
let settings: Settings;
let service: EmbeddingIndexesService;

async function embed(documentId: string, model: string, dimensions: number): Promise<void> {
  const literal = `[${Array.from({ length: dimensions }, () => '0.1').join(',')}]`;
  await prisma.$executeRaw`
    INSERT INTO "document_embedding" ("id", "documentId", "blockId", "model", "embedding", "textHash")
    VALUES (${`${model}-${documentId}`}, ${documentId}, NULL, ${model}, ${literal}::vector, 'x')
  `;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const stamp = Date.now().toString(36);
  const user = await prisma.user.create({
    data: { email: `indexes-${stamp}@example.test`, name: 'Indexes' },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Indexes',
      slug: `indexes-${stamp}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
  const pages: string[] = [];
  for (const title of ['Eins', 'Zwei']) {
    const page = await prisma.document.create({
      data: {
        workspaceId,
        title,
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
      },
    });
    await prisma.$executeRaw`
      INSERT INTO "document_search_index" ("documentId", "workspaceId", "title", "plainText", "updatedAt")
      VALUES (${page.id}, ${workspaceId}, ${title}, 'Text', now())
    `;
    pages.push(page.id);
    await embed(page.id, ACTIVE, 1536);
    await embed(page.id, RETIRED, 1536);
  }
  await embed(pages[0]!, SHADOW_KEY, 256);
  settings = {
    ...settingsSchema.parse({}),
    'search.semanticEnabled': true,
    'search.embeddingModelSlug': ACTIVE,
    'search.embeddingShadowModelSlug': SHADOW,
  };
  service = new EmbeddingIndexesService(
    prisma,
    // Somebody has to be able to pay before a page counts as owed a vector.
    { ...env, OPENROUTER_API_KEY: 'test-key' },
    createLogger({ name: 'embedding-indexes-test', level: 'silent' }),
    { get: async () => settings } as unknown as SettingsService,
  );
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('EmbeddingIndexesService', () => {
  it('says what each index has and what it still misses', async () => {
    const { indexes, semanticEnabled } = await service.list();
    expect(semanticEnabled).toBe(true);
    const of = (key: string) => indexes.find((index) => index.key === key);
    expect(of(ACTIVE)).toMatchObject({ role: 'active', pages: 2, dimensions: 1536 });
    expect(of(SHADOW_KEY)).toMatchObject({
      role: 'shadow',
      model: SHADOW,
      pages: 1,
      dimensions: 256,
    });
    expect(of(SHADOW_KEY)!.missingPages! - of(ACTIVE)!.missingPages!).toBe(1);
    expect(of(RETIRED)).toMatchObject({ role: 'retired', model: null, missingPages: null });
  });

  it('leaves out pages the provider may not see, but not for a local model', async () => {
    const missing = async (key: string) =>
      (await service.list()).indexes.find((index) => index.key === key)!.missingPages!;
    const page = await prisma.document.create({
      data: {
        workspaceId,
        title: 'Drei',
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
      },
    });
    const before = { active: await missing(ACTIVE), shadow: await missing(SHADOW_KEY) };
    await prisma.$executeRaw`
      INSERT INTO "document_search_index" ("documentId", "workspaceId", "title", "plainText", "updatedAt")
      VALUES (${page.id}, ${workspaceId}, 'Drei', 'Text', now())
    `;
    expect(await missing(ACTIVE)).toBe(before.active + 1);
    await prisma.workspaceSetting.create({
      data: { workspaceId, key: 'ai.providerOpenrouterAllowed', value: false },
    });
    expect(await missing(ACTIVE)).toBe(before.active);
    expect(await missing(SHADOW_KEY)).toBe(before.shadow + 1);
    await prisma.document.delete({ where: { id: page.id } });
  });

  it('refuses to delete the two that are kept, also while search is off', async () => {
    settings = { ...settings, 'search.semanticEnabled': false };
    for (const key of [ACTIVE, SHADOW_KEY]) {
      await expect(service.delete(key, userId)).rejects.toMatchObject({ code: 'conflict' });
    }
    await expect(service.delete('test/none', userId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('deletes a retired one and nothing else', async () => {
    expect(await service.delete(RETIRED, userId)).toEqual({ key: RETIRED, deletedVectors: 2 });
    const { indexes } = await service.list();
    expect(indexes.map((index) => index.key)).not.toContain(RETIRED);
    expect(indexes.find((index) => index.key === ACTIVE)?.pages).toBe(2);
  });
});
