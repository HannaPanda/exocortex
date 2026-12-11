import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';

import { createAdopter, takeTitle } from './claims';

/**
 * Resuming a Notion import after the worker died (issue #390, stage 4).
 *
 * The window: a run created a page (or a file, or rows) through the API and
 * died before it recorded the page on its entry. The redelivered run must
 * find that page instead of creating it again, and must not take a page that
 * is somebody else's, older than the claim, or already another entry's.
 * These tests build exactly the state such a crash leaves in the database and
 * ask the adopter what the next run asks it.
 */
let prisma: PrismaClient;
let importerId: string;
let otherId: string;
let workspaceId: string;
let importId: string;
let rootId: string;

const claimedAt = new Date(Date.now() - 60_000);

async function page(
  title: string,
  parentId: string | null,
  options: { createdById?: string; createdAt?: Date; type?: 'PAGE' | 'COLLECTION' } = {},
): Promise<string> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      parentId,
      type: options.type ?? 'PAGE',
      title,
      orderKey: generateOrderKey(null, null),
      createdById: options.createdById ?? importerId,
      updatedById: options.createdById ?? importerId,
      ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
    },
  });
  return document.id;
}

async function entry(path: string, documentId: string | null = null): Promise<string> {
  const row = await prisma.notionImportEntry.create({
    data: {
      importId,
      position: 0,
      kind: 'PAGE',
      path,
      title: path,
      documentId,
      claimedAt,
    },
  });
  return row.id;
}

beforeAll(async () => {
  const env = loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [importer, other] = await Promise.all(
    ['importer', 'other'].map((name) =>
      prisma.user.create({
        data: { email: `claims-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  importerId = importer!.id;
  otherId = other!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Claims ${suffix}`,
      slug: `claims-${suffix}`,
      members: {
        create: [
          { userId: importerId, role: 'OWNER' },
          { userId: otherId, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
  rootId = await page('Notion-Import', null);
  const row = await prisma.notionImport.create({
    data: {
      workspaceId,
      createdById: importerId,
      sourceFilename: 'export.zip',
      sourceBytes: 1,
      status: 'RUNNING',
      rootDocumentId: rootId,
      startedAt: claimedAt,
    },
  });
  importId = row.id;
});

afterAll(async () => {
  await prisma.workspace.delete({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [importerId, otherId] } } });
  await prisma.$disconnect();
});

describe('createAdopter', () => {
  it('finds the page a crashed run created, and only that one', async () => {
    const adopter = createAdopter(prisma, { importId, workspaceId, userId: importerId });
    // Not it: older than the claim, by somebody else, another title, another entry's.
    await page('Alpha', rootId, { createdAt: new Date(claimedAt.getTime() - 1_000) });
    await page('Alpha', rootId, { createdById: otherId });
    await page('Beta', rootId);
    const recorded = await page('Alpha', rootId);
    await entry('recorded.md', recorded);
    // It: what the run made after it claimed the entry and before it died.
    const orphan = await page('Alpha', rootId);

    expect(await adopter.page(claimedAt, rootId, 'Alpha')).toBe(orphan);
    // Without an earlier claim there is nothing to find, whatever lies there.
    expect(await adopter.page(null, rootId, 'Alpha')).toBeNull();

    // Once recorded, the next lookup creates rather than adopts.
    await entry('alpha.md', orphan);
    expect(await adopter.page(claimedAt, rootId, 'Alpha')).toBeNull();
  });

  it('finds the import page itself under the target, never another root', async () => {
    const adopter = createAdopter(prisma, { importId, workspaceId, userId: importerId });
    const target = await page('Ziel', null);
    const created = await page('Notion-Import 2026-12-11', target);
    expect(await adopter.page(claimedAt, target, 'Notion-Import 2026-12-11')).toBe(created);
    // The import's recorded root is never handed out as an entry's page.
    expect(await adopter.page(claimedAt, null, 'Notion-Import')).toBeNull();
  });

  it('names the rows a crashed database entry created, so they are not created twice', async () => {
    const adopter = createAdopter(prisma, { importId, workspaceId, userId: importerId });
    const collection = await page('Aufgaben', rootId, { type: 'COLLECTION' });
    await page('Erste', collection);
    await page('Zweite', collection);
    const rowWithPage = await page('Dritte', collection);
    await entry('dritte.md', rowWithPage);

    const createdBefore = await adopter.unownedRows(claimedAt, collection);
    expect(createdBefore.sort()).toEqual(['Erste', 'Zweite']);
    // The run creates the rows still missing: here only "Vierte".
    const missing = ['Erste', 'Zweite', 'Vierte'].filter(
      (title) => !takeTitle(createdBefore, title),
    );
    expect(missing).toEqual(['Vierte']);
    expect(await adopter.unownedRows(null, collection)).toEqual([]);
  });

  it('finds the file a crashed run uploaded, unless an entry records it', async () => {
    const adopter = createAdopter(prisma, { importId, workspaceId, userId: importerId });
    const holder = await page('Mit Datei', rootId);
    const attachment = await prisma.attachment.create({
      data: {
        workspaceId,
        documentId: holder,
        filename: 'bild.png',
        mimeType: 'image/png',
        byteSize: 3,
        storageKey: `claims-test/${holder}/bild.png`,
        createdById: importerId,
      },
    });
    expect(await adopter.file(claimedAt, holder, 'bild.png')).toBe(attachment.id);
    expect(await adopter.file(claimedAt, holder, 'anderes.png')).toBeNull();
    await prisma.notionImportEntry.create({
      data: {
        importId,
        position: 0,
        kind: 'FILE',
        path: 'bild.png',
        title: 'bild.png',
        documentId: holder,
        attachmentId: attachment.id,
      },
    });
    expect(await adopter.file(claimedAt, holder, 'bild.png')).toBeNull();
  });
});
