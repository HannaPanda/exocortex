import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';

import { excerptAttachmentTrust } from './excerpt-trust';

/**
 * Whether a snippet is a page's own text or its files', for one reader
 * (issue #356), against the real database: the raw read of the files has to
 * agree with the columns `attachmentTrustFor` asks about.
 */
loadDotEnv();

let prisma: PrismaClient;
let workspaceId: string;
let ownerId: string;
let otherId: string;
let ownFilePage: string;
let foreignFilePage: string;
let plainPage: string;

const PAGE_TEXT = 'Notizen zur Steuer.';
const FILE_TEXT = 'Rechnung Nr. 4711 über zwölf Quitten.';

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [owner, other] = await Promise.all(
    ['owner', 'other'].map((name) =>
      prisma.user.create({
        data: { email: `excerpt-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Excerpt trust ${suffix}`,
      slug: `excerpt-trust-${suffix}`,
      members: { create: { userId: ownerId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;

  ownFilePage = await page('Eigene Datei', 'a0');
  foreignFilePage = await page('Fremde Datei', 'a1');
  plainPage = await page('Ohne Datei', 'a2');
  await file(ownFilePage, ownerId, 'CLEAN', suffix);
  await file(foreignFilePage, otherId, 'CLEAN', suffix);
});

afterAll(async () => {
  await prisma.attachment.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  await prisma.$disconnect();
});

async function page(title: string, orderKey: string): Promise<string> {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title,
      orderKey,
      createdById: ownerId,
      updatedById: ownerId,
      content: { create: { yjsState: Buffer.alloc(0), plainText: PAGE_TEXT } },
    },
  });
  return row.id;
}

async function file(
  documentId: string,
  createdById: string,
  screening: 'CLEAN' | 'FLAGGED',
  suffix: string,
): Promise<void> {
  await prisma.attachment.create({
    data: {
      workspaceId,
      documentId,
      filename: 'rechnung.pdf',
      mimeType: 'application/pdf',
      byteSize: 10,
      storageKey: `excerpt-trust/${suffix}/${documentId}`,
      createdById,
      textStatus: 'READY',
      extractedText: FILE_TEXT,
      screening,
    },
  });
}

describe('excerptAttachmentTrust (issue #356)', () => {
  it("answers null for a snippet that is the page's own text, files or not", async () => {
    const trust = await excerptAttachmentTrust(prisma, ownerId, [
      { documentId: foreignFilePage, snippet: '<mark>Steuer</mark>.' },
      { documentId: plainPage, snippet: `${PAGE_TEXT} ${FILE_TEXT}` },
    ]);
    expect(trust).toEqual([null, null]);
  });

  it("names a snippet out of the reader's own screened file trusted, and anyone else's not", async () => {
    const snippet = 'Rechnung Nr. <mark>4711</mark>';
    const trust = await excerptAttachmentTrust(prisma, ownerId, [
      { documentId: ownFilePage, snippet },
      { documentId: foreignFilePage, snippet },
    ]);
    expect(trust).toEqual([
      { trusted: true, reason: 'own_screened' },
      { trusted: false, reason: 'not_own' },
    ]);

    const [forOther] = await excerptAttachmentTrust(prisma, otherId, [
      { documentId: ownFilePage, snippet },
    ]);
    expect(forOther).toEqual({ trusted: false, reason: 'not_own' });
  });

  it('treats the opening of a short page that runs into its file as the file', async () => {
    const [trust] = await excerptAttachmentTrust(prisma, otherId, [
      { documentId: foreignFilePage, snippet: `${PAGE_TEXT} Rechnung Nr. 4711` },
    ]);
    expect(trust).toEqual({ trusted: true, reason: 'own_screened' });
  });

  it('counts a file in the trash only until the page was indexed without it', async () => {
    const snippet = 'Rechnung Nr. <mark>4711</mark>';
    const ask = async () =>
      (
        await excerptAttachmentTrust(prisma, ownerId, [{ documentId: foreignFilePage, snippet }])
      )[0];
    const HOUR = 60 * 60 * 1000;
    const trashedAt = async (deletedAt: Date | null) =>
      prisma.attachment.updateMany({
        where: { documentId: foreignFilePage },
        data: { deletedAt, restorable: deletedAt !== null },
      });
    const before = await ask();
    expect(before).not.toBeNull();

    // Indexed long after the file went: its words cannot be in there.
    await prisma.documentSearchIndex.create({
      data: { documentId: foreignFilePage, workspaceId, title: 'x', plainText: PAGE_TEXT },
    });
    await trashedAt(new Date(Date.now() - 3 * HOUR));
    expect(await ask()).toBeNull();
    // Just now, or never indexed since: they still can.
    await trashedAt(new Date());
    expect(await ask()).toEqual(before);
    await trashedAt(new Date(Date.now() - 3 * HOUR));
    await prisma.$executeRaw`UPDATE "document_search_index" SET "updatedAt" = "updatedAt" - INTERVAL '5 hours' WHERE "documentId" = ${foreignFilePage}`;
    expect(await ask()).toEqual(before);
    await trashedAt(null);
  });
});
