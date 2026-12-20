import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createLogger, type Logger } from '@exocortex/logger';

import { describeCollectionFor } from './collection-description';
import { rowsForeignText } from './foreign-text';
import { createPrismaClient, generateOrderKey, type PrismaClient } from './index';

/**
 * Whether a database's rows hold text from outside, for one reader (issue
 * #425), against real PostgreSQL: the mark on a calendar mirror, a rollup
 * over one, and a value an AI fill wrote from foreign material.
 */
const env = loadWorkerEnv();
const logger: Logger = createLogger({ name: 'foreign-text-test', level: 'silent' });

let prisma: PrismaClient;
let workspaceId: string;
let ownerId: string;
let otherId: string;
let mirrorId: string;
let mirrorRowId: string;
let plainId: string;
let plainRowId: string;
let rollupId: string;
let filledId: string;
let filledRowId: string;
let ownFilledRowId: string;
let rolledFilledId: string;

async function collection(title: string, foreignOrigin: string | null): Promise<string> {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title,
      type: 'COLLECTION',
      foreignOrigin,
      orderKey: generateOrderKey(null, null),
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  return row.id;
}

async function textColumn(documentId: string, name: string): Promise<string> {
  const property = await prisma.databaseProperty.create({
    data: { documentId, type: 'TEXT', name, orderKey: 'a0' },
  });
  return property.id;
}

async function row(
  collectionId: string,
  title: string,
  values: { propertyId: string; textValue?: string; jsonValue?: string[]; aiRunId?: string }[],
): Promise<string> {
  const created = await prisma.document.create({
    data: {
      workspaceId,
      parentId: collectionId,
      title,
      type: 'PAGE',
      orderKey: generateOrderKey(null, null),
      createdById: ownerId,
      updatedById: ownerId,
      propertyValues: { create: values },
    },
  });
  return created.id;
}

/** One AI fill batch by `requesterId`, with one answered cell. */
async function filled(input: {
  collectionId: string;
  propertyId: string;
  requesterId: string;
  materialOrigin: string | null;
  materialTrusted: boolean;
  title: string;
}): Promise<string> {
  const run = await prisma.aiRun.create({
    data: {
      kind: 'FILL',
      workspaceId,
      createdById: input.requesterId,
      status: 'COMPLETED',
      provider: 'mock',
      model: 'mock',
      messages: [],
    },
  });
  await prisma.databaseAiFillRun.create({
    data: {
      aiRunId: run.id,
      databaseId: input.collectionId,
      propertyId: input.propertyId,
      mode: 'EMPTY_ONLY',
      preset: 'SUMMARY',
      allowNewOptions: false,
      useContent: true,
      useProperties: true,
      useAttachments: true,
    },
  });
  const rowId = await row(input.collectionId, input.title, [
    { propertyId: input.propertyId, textValue: 'Zusammenfassung', aiRunId: run.id },
  ]);
  await prisma.databaseAiFillCell.create({
    data: {
      aiRunId: run.id,
      rowId,
      propertyId: input.propertyId,
      position: 0,
      status: 'FILLED',
      materialOrigin: input.materialOrigin,
      materialTrusted: input.materialTrusted,
    },
  });
  return rowId;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [owner, other] = await Promise.all(
    ['owner', 'other'].map((name) =>
      prisma.user.create({
        data: { email: `foreign-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Foreign text ${suffix}`,
      slug: `foreign-text-${suffix}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: otherId, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;

  mirrorId = await collection('Kalender', 'calendar');
  const description = await textColumn(mirrorId, 'Beschreibung');
  mirrorRowId = await row(mirrorId, 'Einladung', [
    { propertyId: description, textValue: 'Vom Veranstalter geschrieben.' },
  ]);

  plainId = await collection('Aufgaben', null);
  const notes = await textColumn(plainId, 'Notizen');
  plainRowId = await row(plainId, 'Einkaufen', [{ propertyId: notes, textValue: 'Brot' }]);

  // A rollup over the mirror shows its values in another database.
  rollupId = await collection('Projekte', null);
  const relation = await prisma.databaseProperty.create({
    data: {
      documentId: rollupId,
      type: 'RELATION',
      name: 'Termine',
      orderKey: 'a0',
      config: { targetCollectionId: mirrorId },
    },
  });
  await prisma.databaseProperty.create({
    data: {
      documentId: rollupId,
      type: 'ROLLUP',
      name: 'Erster Termin',
      orderKey: 'a1',
      config: { relationPropertyId: relation.id, targetPropertyId: description, aggregate: 'min' },
    },
  });

  filledId = await collection('Briefe', null);
  const summary = await textColumn(filledId, 'Zusammenfassung');
  filledRowId = await filled({
    collectionId: filledId,
    propertyId: summary,
    requesterId: ownerId,
    materialOrigin: 'attachment',
    materialTrusted: false,
    title: 'Fremder Brief',
  });
  ownFilledRowId = await filled({
    collectionId: filledId,
    propertyId: summary,
    requesterId: ownerId,
    materialOrigin: 'attachment',
    materialTrusted: true,
    title: 'Eigener Brief',
  });

  // A rollup over that column shows a value the model wrote from a file.
  rolledFilledId = await collection('Akten', null);
  const letters = await prisma.databaseProperty.create({
    data: {
      documentId: rolledFilledId,
      type: 'RELATION',
      name: 'Briefe',
      orderKey: 'a0',
      config: { targetCollectionId: filledId },
    },
  });
  await prisma.databaseProperty.create({
    data: {
      documentId: rolledFilledId,
      type: 'ROLLUP',
      name: 'Erste Zusammenfassung',
      orderKey: 'a1',
      config: { relationPropertyId: letters.id, targetPropertyId: summary, aggregate: 'min' },
    },
  });
}, 60_000);

afterAll(async () => {
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  await prisma.$disconnect();
});

describe('rowsForeignText (issue #425)', () => {
  it("names a calendar mirror's rows foreign, for every reader and every row", async () => {
    for (const readerId of [ownerId, otherId]) {
      expect(
        await rowsForeignText(prisma, {
          collectionId: mirrorId,
          rowIds: [mirrorRowId],
          readerId,
        }),
      ).toEqual({ origin: 'calendar', trusted: false });
    }
  });

  it('says nothing about a database of our own', async () => {
    expect(
      await rowsForeignText(prisma, {
        collectionId: plainId,
        rowIds: [plainRowId],
        readerId: ownerId,
      }),
    ).toBeNull();
  });

  it('names a database foreign whose rollup reads a mirror', async () => {
    expect(
      await rowsForeignText(prisma, { collectionId: rollupId, rowIds: [], readerId: ownerId }),
    ).toEqual({ origin: 'calendar', trusted: false });
  });

  it('names a database foreign whose rollup reads an AI value made from a file', async () => {
    expect(
      await rowsForeignText(prisma, {
        collectionId: rolledFilledId,
        rowIds: [],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'attachment', trusted: false });
  });

  it('reads an AI value by what its cell read, trusted only by its requester', async () => {
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [filledRowId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'attachment', trusted: false });
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [ownFilledRowId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'attachment', trusted: true });
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [ownFilledRowId],
        readerId: otherId,
      }),
    ).toEqual({ origin: 'attachment', trusted: false });
  });
});

describe('describeCollectionFor (issue #425)', () => {
  it("names a mirror's description foreign and a plain database's not", async () => {
    const mirror = await describeCollectionFor({
      prisma,
      workspaceId,
      documentId: mirrorId,
      viewId: null,
      readerId: ownerId,
      logger,
    });
    expect(mirror.text).toContain('Beschreibung');
    expect(mirror.foreignText).toEqual({ origin: 'calendar', trusted: false });

    const plain = await describeCollectionFor({
      prisma,
      workspaceId,
      documentId: plainId,
      viewId: null,
      readerId: ownerId,
      logger,
    });
    expect(plain.foreignText).toBeNull();
  });
});
