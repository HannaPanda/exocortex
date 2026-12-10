import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import {
  ENTITY_PROPERTY_NAMES,
  ENTITY_TYPE_LABELS,
  type Settings,
  settingsSchema,
} from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type JobContext } from '@exocortex/queue';

import { extractEntities, invalidateEntityRegistryCache } from './entity-extraction';
import { createEntityRescanProcessor } from './entity-rescan';

/**
 * The extraction half of the entity layer (issue #47), against the real
 * database.
 *
 * What is worth testing here is not the matcher -- `entity-matching.test.ts`
 * covers that without a database -- but the three things only a database can
 * get wrong: that a re-run replaces rather than accumulates, that a manual edge
 * survives it, and that the entity rows do not match themselves.
 */
const logger: Logger = createLogger({ name: 'worker-test', level: 'silent' });

let prisma: PrismaClient;
let workspaceId: string;
let userId: string;
let databaseId: string;
let hostId: string;
let serviceId: string;

function settingsWith(overrides: Partial<Settings> = {}): Settings {
  return {
    ...settingsSchema.parse({}),
    'entities.databaseId': databaseId,
    ...overrides,
  } as Settings;
}

async function createDocument(input: {
  title: string;
  parentId: string | null;
  type?: 'PAGE' | 'COLLECTION';
  plainText?: string;
}): Promise<string> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      parentId: input.parentId,
      type: input.type ?? 'PAGE',
      title: input.title,
      orderKey: generateOrderKey(null, null),
      createdById: userId,
      updatedById: userId,
      content: {
        create: {
          yjsState: Buffer.from([]),
          plainText: input.plainText ?? '',
          materializedAt: new Date(),
        },
      },
    },
  });
  return document.id;
}

async function setAliases(rowId: string, aliases: string): Promise<void> {
  const property = await prisma.databaseProperty.findFirstOrThrow({
    where: { documentId: databaseId, name: ENTITY_PROPERTY_NAMES.aliases },
    select: { id: true },
  });
  await prisma.documentPropertyValue.upsert({
    where: { documentId_propertyId: { documentId: rowId, propertyId: property.id } },
    create: { documentId: rowId, propertyId: property.id, textValue: aliases },
    update: { textValue: aliases },
  });
}

beforeAll(async () => {
  const env = loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });

  const suffix = Date.now().toString(36);
  const user = await prisma.user.create({
    data: { email: `ent-worker-${suffix}@exocortex.test`, name: 'Worker', emailVerified: true },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Entity extraction ${suffix}`,
      slug: `entity-extraction-${suffix}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;

  databaseId = await createDocument({ title: 'Entitäten', parentId: null, type: 'COLLECTION' });
  const typeProperty = await prisma.databaseProperty.create({
    data: {
      documentId: databaseId,
      type: 'SELECT',
      name: ENTITY_PROPERTY_NAMES.type,
      orderKey: generateOrderKey(null, null),
      options: {
        create: {
          label: ENTITY_TYPE_LABELS.host,
          color: 'purple',
          orderKey: generateOrderKey(null, null),
        },
      },
    },
    include: { options: true },
  });
  await prisma.databaseProperty.create({
    data: {
      documentId: databaseId,
      type: 'TEXT',
      name: ENTITY_PROPERTY_NAMES.aliases,
      orderKey: generateOrderKey(typeProperty.orderKey, null),
    },
  });

  hostId = await createDocument({ title: 'fpb2', parentId: databaseId });
  serviceId = await createDocument({ title: 'Orielle', parentId: databaseId });
  await setAliases(hostId, 'der Hetzner-Server');
  await prisma.documentPropertyValue.create({
    data: {
      documentId: hostId,
      propertyId: typeProperty.id,
      textValue: typeProperty.options[0]?.id ?? '',
    },
  });
});

afterAll(async () => {
  await prisma.workspace.delete({ where: { id: workspaceId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  // The registry is cached for half a minute inside the pass; a suite that
  // changes aliases between cases would otherwise match against the last one.
  invalidateEntityRegistryCache();
});

describe('extractEntities', () => {
  it('links a page to every entity it names, once each', async () => {
    const page = await createDocument({ title: 'Betrieb', parentId: null });
    const result = await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Orielle läuft auf fpb2. Auf fpb2 liegt auch der Key.',
      settings: settingsWith(),
      logger,
    });

    expect(result.mentions).toBe(2);
    const mentions = await prisma.entityMention.findMany({
      where: { documentId: page },
      select: { entityDocumentId: true, occurrences: true },
    });
    expect(mentions).toHaveLength(2);
    expect(mentions.find((m) => m.entityDocumentId === hostId)?.occurrences).toBe(2);
  });

  it('replaces the previous answer instead of adding to it', async () => {
    const page = await createDocument({ title: 'Wechsel', parentId: null });
    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Orielle und fpb2.',
      settings: settingsWith(),
      logger,
    });
    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Nur noch Orielle.',
      settings: settingsWith(),
      logger,
    });

    const remaining = await prisma.entityMention.findMany({
      where: { documentId: page },
      select: { entityDocumentId: true },
    });
    expect(remaining.map((mention) => mention.entityDocumentId)).toEqual([serviceId]);
  });

  it('leaves a manual edge alone when the name is gone from the page', async () => {
    const page = await createDocument({ title: 'Von Hand', parentId: null });
    await prisma.entityMention.create({
      data: {
        entityDocumentId: hostId,
        documentId: page,
        workspaceId,
        alias: 'fpb2',
        aliasKey: 'fpb2',
        occurrences: 1,
        context: 'Handelt davon, ohne es zu nennen.',
        source: 'MANUAL',
      },
    });

    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Hier steht kein einziger bekannter Name.',
      settings: settingsWith(),
      logger,
    });

    const survivor = await prisma.entityMention.findFirst({
      where: { documentId: page },
      select: { source: true, context: true },
    });
    expect(survivor?.source).toBe('MANUAL');
    expect(survivor?.context).toBe('Handelt davon, ohne es zu nennen.');
  });

  it('does not let an entity row mention itself', async () => {
    await extractEntities(prisma, {
      documentId: hostId,
      workspaceId,
      plainText: 'fpb2 ist ein Host. fpb2 steht in Falkenstein.',
      settings: settingsWith(),
      logger,
    });
    expect(await prisma.entityMention.count({ where: { documentId: hostId } })).toBe(0);
  });

  it('does nothing at all when no database is configured', async () => {
    const page = await createDocument({ title: 'Aus', parentId: null });
    const result = await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Orielle läuft auf fpb2.',
      settings: settingsWith({ 'entities.databaseId': null }),
      logger,
    });
    expect(result).toEqual({ mentions: 0, candidates: 0 });
    expect(await prisma.entityMention.count({ where: { documentId: page } })).toBe(0);
  });

  it('collects a repeated unknown name as a candidate, with one sighting per page', async () => {
    const page = await createDocument({ title: 'Vorschlag', parentId: null });
    const text = 'Mailpit fängt die Mails. Mailpit läuft im Container.';
    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: text,
      settings: settingsWith(),
      logger,
    });
    // Twice, to prove a re-save does not look like a second page.
    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: text,
      settings: settingsWith(),
      logger,
    });

    const candidate = await prisma.entityCandidate.findUnique({
      where: { phraseKey: 'mailpit' },
      include: { sightings: true },
    });
    expect(candidate?.sightings).toHaveLength(1);

    await prisma.entityCandidate.delete({ where: { id: candidate?.id ?? '' } });
  });

  it('survives two passes over the same page at the same time', async () => {
    // Two saves in quick succession materialize the page on two workers at
    // once (issue #386). Before the per-page lock the second insert of the
    // same sighting was a unique violation and that pass's edges were lost.
    const page = await createDocument({ title: 'Wettlauf', parentId: null });
    const text = 'Grafana zeigt fpb2. Grafana warnt, wenn der Hetzner-Server voll ist.';
    const pass = () =>
      extractEntities(prisma, {
        documentId: page,
        workspaceId,
        plainText: text,
        settings: settingsWith(),
        logger,
      });

    const results = await Promise.allSettled([pass(), pass(), pass(), pass()]);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);

    const candidate = await prisma.entityCandidate.findUnique({
      where: { phraseKey: 'grafana' },
      include: { sightings: true },
    });
    expect(candidate?.sightings).toHaveLength(1);
    const mentions = await prisma.entityMention.findMany({ where: { documentId: page } });
    expect(mentions.map((mention) => mention.entityDocumentId)).toEqual([hostId]);

    await prisma.entityCandidate.delete({ where: { id: candidate?.id ?? '' } });
  });

  it('proposes nothing when candidates are switched off', async () => {
    const page = await createDocument({ title: 'Ohne Vorschläge', parentId: null });
    const result = await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Hocuspocus hier. Hocuspocus dort.',
      settings: settingsWith({ 'entities.candidatesEnabled': false }),
      logger,
    });
    expect(result.candidates).toBe(0);
    expect(
      await prisma.entityCandidate.findUnique({ where: { phraseKey: 'hocuspocus' } }),
    ).toBeNull();
  });
});

describe('the rescan job', () => {
  async function runRescan(entityDocumentId: string, settings: Settings): Promise<void> {
    const processor = createEntityRescanProcessor({ prisma, settings: async () => settings });
    await processor({
      payload: {
        correlationId: 'rescan-test',
        entityDocumentId,
        userId,
        reason: 'created',
      },
      job: { id: 'test-job', attemptsMade: 0 },
      logger,
      reportProgress: async () => {},
    } as unknown as JobContext<'entity-rescan'>);
  }

  it('finds the name on pages that already existed', async () => {
    const page = await createDocument({
      title: 'Ältere Notiz',
      parentId: null,
      // Both spellings, to prove the rescan counts every alias into one edge.
      plainText: 'Damals lief das noch auf fpb2. der Hetzner-Server stand in Falkenstein.',
    });

    await runRescan(hostId, settingsWith());

    const mention = await prisma.entityMention.findFirst({
      where: { documentId: page, entityDocumentId: hostId },
      select: { occurrences: true },
    });
    expect(mention?.occurrences).toBe(2);
  });

  it("keeps the page's other entities instead of replacing them", async () => {
    const page = await createDocument({ title: 'Beides', parentId: null });
    await extractEntities(prisma, {
      documentId: page,
      workspaceId,
      plainText: 'Orielle läuft dort.',
      settings: settingsWith(),
      logger,
    });
    await prisma.documentContent.update({
      where: { documentId: page },
      data: { plainText: 'Orielle läuft auf fpb2.' },
    });

    await runRescan(hostId, settingsWith());

    const linked = await prisma.entityMention.findMany({
      where: { documentId: page },
      select: { entityDocumentId: true },
    });
    expect(linked.map((mention) => mention.entityDocumentId).sort()).toEqual(
      [hostId, serviceId].sort(),
    );
  });

  it('works even when the settings still say no database is configured', async () => {
    // The exact window that broke the very first rescan on this deployment: the
    // worker caches settings for fifteen seconds, and the first entity is
    // created seconds after the database was provisioned.
    const page = await createDocument({
      title: 'Trotzdem',
      parentId: null,
      plainText: 'Auch hier steht fpb2.',
    });

    await runRescan(hostId, settingsWith({ 'entities.databaseId': null }));

    expect(
      await prisma.entityMention.count({ where: { documentId: page, entityDocumentId: hostId } }),
    ).toBe(1);
  });

  it('does nothing when the layer is switched off', async () => {
    const page = await createDocument({
      title: 'Abgeschaltet',
      parentId: null,
      plainText: 'Und hier fpb2.',
    });

    await runRescan(hostId, settingsWith({ 'entities.enabled': false }));

    expect(await prisma.entityMention.count({ where: { documentId: page } })).toBe(0);
  });
});
