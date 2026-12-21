import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';

import { excerptAttachmentTrust } from './excerpt-trust';
import { listForeignContentRows } from './foreign-content-list';
import {
  aiCellKey,
  contentDigest,
  currentAiCellFingerprints,
  currentAppointmentFingerprints,
  currentFileFingerprints,
  fileDigestColumns,
  validAiCellMarks,
  validAppointmentMarks,
  validFileMarks,
} from './foreign-marks';
import { rowsForeignText } from './foreign-text';
import { createPrismaClient, generateOrderKey, Prisma, type PrismaClient } from './index';

/**
 * A person's mark that one piece of stored foreign text is safe (issue #430),
 * against real PostgreSQL: the fingerprint PostgreSQL computes is the one
 * the code computes, a mark counts for its person and its content only, and
 * the list holds what the person may read.
 */
const env = loadWorkerEnv();

let prisma: PrismaClient;
let workspaceId: string;
let foreignWorkspaceId: string;
let ownerId: string;
let otherId: string;
let mirrorId: string;
let appointmentId: string;
let secondAppointmentId: string;
let descriptionId: string;
let filledId: string;
let summaryId: string;
let filledRowId: string;
let pageId: string;
let fileId: string;
let unreadableFileId: string;

const LETTER = 'Grüße aus Köln – bitte lies weiter.';

async function document(input: {
  workspace?: string;
  title: string;
  type: 'PAGE' | 'COLLECTION';
  parentId?: string;
  foreignOrigin?: string;
}): Promise<string> {
  const created = await prisma.document.create({
    data: {
      workspaceId: input.workspace ?? workspaceId,
      parentId: input.parentId ?? null,
      title: input.title,
      type: input.type,
      foreignOrigin: input.foreignOrigin ?? null,
      orderKey: generateOrderKey(null, null),
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  return created.id;
}

async function file(input: { workspace: string; documentId: string; name: string }) {
  const created = await prisma.attachment.create({
    data: {
      workspaceId: input.workspace,
      documentId: input.documentId,
      filename: input.name,
      mimeType: 'application/pdf',
      byteSize: 10,
      storageKey: `test/foreign-marks/${Date.now().toString(36)}-${input.name}`,
      createdById: otherId,
      extractedText: LETTER,
      textStatus: 'READY',
      screening: 'CLEAN',
    },
  });
  return created.id;
}

async function mark(input: {
  userId: string;
  kind: 'FILE' | 'APPOINTMENT' | 'AI_CELL';
  subjectId: string;
  propertyId?: string;
  fingerprint: string;
}): Promise<void> {
  await prisma.foreignContentMark.upsert({
    where: {
      userId_kind_subjectId_propertyId: {
        userId: input.userId,
        kind: input.kind,
        subjectId: input.subjectId,
        propertyId: input.propertyId ?? '',
      },
    },
    create: { ...input, propertyId: input.propertyId ?? '', workspaceId },
    update: { fingerprint: input.fingerprint },
  });
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [owner, other] = await Promise.all(
    ['owner', 'other'].map((name) =>
      prisma.user.create({
        data: { email: `marks-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Marks ${suffix}`,
      slug: `marks-${suffix}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: otherId, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
  // A workspace the owner is not a member of: nothing in it may be listed for them.
  const foreign = await prisma.workspace.create({
    data: {
      name: `Marks other ${suffix}`,
      slug: `marks-other-${suffix}`,
      members: { create: [{ userId: otherId, role: 'OWNER' }] },
    },
  });
  foreignWorkspaceId = foreign.id;

  mirrorId = await document({ title: 'Kalender', type: 'COLLECTION', foreignOrigin: 'calendar' });
  descriptionId = (
    await prisma.databaseProperty.create({
      data: { documentId: mirrorId, type: 'TEXT', name: 'Beschreibung', orderKey: 'a0' },
    })
  ).id;
  appointmentId = await document({ title: 'Einladung', type: 'PAGE', parentId: mirrorId });
  secondAppointmentId = await document({ title: 'Treffen', type: 'PAGE', parentId: mirrorId });
  await prisma.documentPropertyValue.createMany({
    data: [
      { documentId: appointmentId, propertyId: descriptionId, textValue: 'Vom Veranstalter.' },
      { documentId: secondAppointmentId, propertyId: descriptionId, textValue: 'Auch fremd.' },
    ],
  });

  filledId = await document({ title: 'Briefe', type: 'COLLECTION' });
  summaryId = (
    await prisma.databaseProperty.create({
      data: { documentId: filledId, type: 'TEXT', name: 'Zusammenfassung', orderKey: 'a0' },
    })
  ).id;
  const run = await prisma.aiRun.create({
    data: {
      kind: 'FILL',
      workspaceId,
      createdById: otherId,
      status: 'COMPLETED',
      provider: 'mock',
      model: 'mock',
      messages: [],
    },
  });
  await prisma.databaseAiFillRun.create({
    data: {
      aiRunId: run.id,
      databaseId: filledId,
      propertyId: summaryId,
      mode: 'EMPTY_ONLY',
      preset: 'SUMMARY',
      allowNewOptions: false,
      useContent: true,
      useProperties: true,
      useAttachments: true,
    },
  });
  filledRowId = await document({ title: 'Fremder Brief', type: 'PAGE', parentId: filledId });
  await prisma.documentPropertyValue.create({
    data: {
      documentId: filledRowId,
      propertyId: summaryId,
      textValue: 'Zusammenfassung',
      aiRunId: run.id,
    },
  });
  await prisma.databaseAiFillCell.create({
    data: {
      aiRunId: run.id,
      rowId: filledRowId,
      propertyId: summaryId,
      position: 0,
      status: 'FILLED',
      materialOrigin: 'attachment',
      materialTrusted: false,
    },
  });

  pageId = await document({ title: 'Akte', type: 'PAGE' });
  await prisma.documentContent.create({
    data: { documentId: pageId, yjsState: Buffer.from([]), plainText: 'Eigener Text der Seite.' },
  });
  fileId = await file({ workspace: workspaceId, documentId: pageId, name: 'brief.pdf' });
  const unreadablePage = await document({
    workspace: foreignWorkspaceId,
    title: 'Fremde Akte',
    type: 'PAGE',
  });
  unreadableFileId = await file({
    workspace: foreignWorkspaceId,
    documentId: unreadablePage,
    name: 'geheim.pdf',
  });
}, 60_000);

afterAll(async () => {
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, foreignWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  await prisma.$disconnect();
});

async function fileFingerprintNow(id: string): Promise<string> {
  return (await currentFileFingerprints(prisma, [id])).get(id) ?? '';
}

describe('the fingerprint (issue #430)', () => {
  it('is the same whether PostgreSQL or the code digests the text', async () => {
    const rows = await prisma.$queryRaw<{ textDigest: string; descriptionDigest: string }[]>(
      Prisma.sql`SELECT ${fileDigestColumns('attachment')} FROM "attachment" WHERE "id" = ${fileId}`,
    );
    expect(rows[0]).toEqual({
      textDigest: contentDigest(LETTER),
      descriptionDigest: contentDigest(null),
    });
  });
});

describe('a mark on a file', () => {
  it('trusts the file for the person who marked it, and for nobody else', async () => {
    const fingerprint = await fileFingerprintNow(fileId);
    await mark({ userId: ownerId, kind: 'FILE', subjectId: fileId, fingerprint });

    expect(await validFileMarks(prisma, ownerId, [fileId])).toEqual(new Set([fileId]));
    expect(await validFileMarks(prisma, otherId, [fileId])).toEqual(new Set());

    const excerpt = [{ documentId: pageId, snippet: 'bitte <mark>lies</mark> weiter' }];
    expect((await excerptAttachmentTrust(prisma, ownerId, excerpt))[0]?.trusted).toBe(true);
  });

  it('stops counting once the text is corrected, without anybody deleting it', async () => {
    await prisma.attachment.update({
      where: { id: fileId },
      data: { correctedText: `${LETTER} Nachtrag.`, textCorrectedById: otherId },
    });
    expect(await validFileMarks(prisma, ownerId, [fileId])).toEqual(new Set());
    const excerpt = [{ documentId: pageId, snippet: 'bitte <mark>lies</mark> weiter' }];
    expect((await excerptAttachmentTrust(prisma, ownerId, excerpt))[0]?.trusted).toBe(false);
    expect(await prisma.foreignContentMark.count({ where: { subjectId: fileId } })).toBe(1);
  });
});

describe('a mark on an appointment', () => {
  it('trusts the rows shown only when every one of them is marked, for the marker only', async () => {
    const fingerprint =
      (await currentAppointmentFingerprints(prisma, [appointmentId])).get(appointmentId) ?? '';
    await mark({ userId: ownerId, kind: 'APPOINTMENT', subjectId: appointmentId, fingerprint });

    expect(
      await rowsForeignText(prisma, {
        collectionId: mirrorId,
        rowIds: [appointmentId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'calendar', trusted: true });
    // A second, unmarked appointment in the same answer keeps it foreign.
    expect(
      await rowsForeignText(prisma, {
        collectionId: mirrorId,
        rowIds: [appointmentId, secondAppointmentId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'calendar', trusted: false });
    // The calendar as a whole has no mark, and another member has none.
    expect(
      await rowsForeignText(prisma, { collectionId: mirrorId, rowIds: [], readerId: ownerId }),
    ).toEqual({ origin: 'calendar', trusted: false });
    expect(
      await rowsForeignText(prisma, {
        collectionId: mirrorId,
        rowIds: [appointmentId],
        readerId: otherId,
      }),
    ).toEqual({ origin: 'calendar', trusted: false });
  });

  it('lapses with a new version of the appointment', async () => {
    await prisma.documentPropertyValue.update({
      where: { documentId_propertyId: { documentId: appointmentId, propertyId: descriptionId } },
      data: { textValue: 'Vom Veranstalter, geändert.' },
    });
    expect(await validAppointmentMarks(prisma, ownerId, [appointmentId])).toEqual(new Set());
    expect(
      await rowsForeignText(prisma, {
        collectionId: mirrorId,
        rowIds: [appointmentId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'calendar', trusted: false });
  });
});

describe('a mark on an AI value', () => {
  it('trusts the value for its marker until a new value is written', async () => {
    const key = aiCellKey(filledRowId, summaryId);
    const fingerprint =
      (
        await currentAiCellFingerprints(prisma, [{ rowId: filledRowId, propertyId: summaryId }])
      ).get(key) ?? '';
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [filledRowId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'attachment', trusted: false });

    await mark({
      userId: ownerId,
      kind: 'AI_CELL',
      subjectId: filledRowId,
      propertyId: summaryId,
      fingerprint,
    });
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [filledRowId],
        readerId: ownerId,
      }),
    ).toEqual({ origin: 'attachment', trusted: true });
    expect(
      await rowsForeignText(prisma, {
        collectionId: filledId,
        rowIds: [filledRowId],
        readerId: otherId,
      }),
    ).toEqual({ origin: 'attachment', trusted: false });

    await prisma.documentPropertyValue.update({
      where: { documentId_propertyId: { documentId: filledRowId, propertyId: summaryId } },
      data: { textValue: 'Neu geschrieben' },
    });
    expect(
      await validAiCellMarks(prisma, ownerId, [{ rowId: filledRowId, propertyId: summaryId }]),
    ).toEqual(new Set());
  });
});

describe('the list', () => {
  it('holds what is foreign and readable for the person, and nothing of another workspace', async () => {
    const rows = await listForeignContentRows(prisma, {
      readerId: ownerId,
      state: 'all',
      offset: 0,
      limit: 100,
    });
    const subjects = rows.map((row) => `${row.kind}:${row.subjectId}`);
    expect(subjects).toEqual(
      expect.arrayContaining([
        `file:${fileId}`,
        `appointment:${appointmentId}`,
        `appointment:${secondAppointmentId}`,
        `ai_cell:${filledRowId}`,
      ]),
    );
    expect(subjects).not.toContain(`file:${unreadableFileId}`);

    const marked = await listForeignContentRows(prisma, {
      readerId: ownerId,
      kind: 'appointment',
      state: 'marked',
      offset: 0,
      limit: 100,
    });
    expect(marked.map((row) => row.subjectId)).toEqual([appointmentId]);

    const searched = await listForeignContentRows(prisma, {
      readerId: ownerId,
      q: 'brief.p',
      state: 'all',
      offset: 0,
      limit: 100,
    });
    expect(searched.map((row) => row.subjectId)).toEqual([fileId]);
  });

  it("leaves out the uploader's own file once it is screened clean", async () => {
    const rows = await listForeignContentRows(prisma, {
      readerId: otherId,
      kind: 'file',
      state: 'all',
      offset: 0,
      limit: 100,
    });
    // The other member uploaded both files and corrected one: both are their own.
    expect(rows.map((row) => row.subjectId)).toEqual([]);
  });
});
