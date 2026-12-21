import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';

import { type ExocortexCredential } from '../auth/session.guard';
import { runWithRequestContext } from '../common/correlation';
import { type WorkItemActor } from '../work-items/work-item-actor';

import { type ForeignMarkCaller, ForeignContentService } from './foreign-content.service';

/**
 * "Als fremd markiert" and "Ist sicher" against the real database (issue
 * #430): who may mark, what a mark is bound to, what the list shows and to
 * whom. Whether a mark then lets a run write is proven in the worker
 * (`processors.integration.test.ts`) and in `foreign-marks.integration.test.ts`.
 */
loadDotEnv();

let prisma: PrismaClient;
let service: ForeignContentService;
let ownerId: string;
let otherId: string;
let strangerId: string;
let workspaceId: string;
let strangerWorkspaceId: string;
let fileId: string;
let ownFileId: string;
let strangerFileId: string;
let mirrorId: string;
let appointmentId: string;

function caller(
  userId: () => string,
  credential: ExocortexCredential,
  kind: WorkItemActor['kind'] = 'human',
): ForeignMarkCaller {
  return { actor: { kind, userId: userId(), agentLabel: null }, credential };
}
const person = () => caller(() => ownerId, 'session');

async function page(workspace: string, title: string, createdById: string): Promise<string> {
  const created = await prisma.document.create({
    data: {
      workspaceId: workspace,
      title,
      type: 'PAGE',
      orderKey: generateOrderKey(null, null),
      createdById,
      updatedById: createdById,
    },
  });
  return created.id;
}

async function file(input: {
  workspace: string;
  documentId: string;
  createdById: string;
  name: string;
  screening: 'CLEAN' | 'FLAGGED' | null;
}): Promise<string> {
  const created = await prisma.attachment.create({
    data: {
      workspaceId: input.workspace,
      documentId: input.documentId,
      filename: input.name,
      mimeType: 'application/pdf',
      byteSize: 10,
      storageKey: `test/foreign-content/${Date.now().toString(36)}-${input.name}`,
      createdById: input.createdById,
      extractedText: `Text von ${input.name}`,
      textStatus: 'READY',
      screening: input.screening,
    },
  });
  return created.id;
}

async function entryOf(subjectId: string, userId = ownerId) {
  const list = await service.list(userId, { state: 'all', limit: 100 });
  return list.entries.find((entry) => entry.subjectId === subjectId) ?? null;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  service = new ForeignContentService(prisma);
  const suffix = Date.now().toString(36);
  const [owner, other, stranger] = await Promise.all(
    ['owner', 'other', 'stranger'].map((name) =>
      prisma.user.create({
        data: { email: `foreign-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  strangerId = stranger!.id;
  workspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Foreign content ${suffix}`,
        slug: `foreign-content-${suffix}`,
        members: {
          create: [
            { userId: ownerId, role: 'OWNER' },
            { userId: otherId, role: 'MEMBER' },
          ],
        },
      },
    })
  ).id;
  strangerWorkspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Foreign content stranger ${suffix}`,
        slug: `foreign-content-stranger-${suffix}`,
        members: { create: [{ userId: strangerId, role: 'OWNER' }] },
      },
    })
  ).id;

  const shared = await page(workspaceId, 'Akte', ownerId);
  fileId = await file({
    workspace: workspaceId,
    documentId: shared,
    createdById: otherId,
    name: 'angebot.pdf',
    screening: 'CLEAN',
  });
  ownFileId = await file({
    workspace: workspaceId,
    documentId: shared,
    createdById: ownerId,
    name: 'eigenes.pdf',
    screening: 'CLEAN',
  });
  const hidden = await page(strangerWorkspaceId, 'Fremd', strangerId);
  strangerFileId = await file({
    workspace: strangerWorkspaceId,
    documentId: hidden,
    createdById: strangerId,
    name: 'geheim.pdf',
    screening: 'FLAGGED',
  });

  mirrorId = (
    await prisma.document.create({
      data: {
        workspaceId,
        title: 'Kalender',
        type: 'COLLECTION',
        foreignOrigin: 'calendar',
        orderKey: generateOrderKey(null, null),
        createdById: ownerId,
        updatedById: ownerId,
      },
    })
  ).id;
  const where = await prisma.databaseProperty.create({
    data: { documentId: mirrorId, type: 'TEXT', name: 'Ort', orderKey: 'a0' },
  });
  appointmentId = (
    await prisma.document.create({
      data: {
        workspaceId,
        parentId: mirrorId,
        title: 'Einladung',
        type: 'PAGE',
        orderKey: generateOrderKey(null, null),
        createdById: ownerId,
        updatedById: ownerId,
        propertyValues: { create: [{ propertyId: where.id, textValue: 'Raum 4' }] },
      },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, strangerWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId, strangerId] } } });
  await prisma.$disconnect();
});

describe('the list (issue #430)', () => {
  it('shows what is foreign for the reader and readable by them, with its reason', async () => {
    const list = await service.list(ownerId, { state: 'all', limit: 100 });
    const ids = list.entries.map((entry) => entry.subjectId);
    expect(ids).toContain(fileId);
    expect(ids).toContain(appointmentId);
    // Their own clean upload is not foreign; a file in a workspace they are
    // not a member of is not theirs to see.
    expect(ids).not.toContain(ownFileId);
    expect(ids).not.toContain(strangerFileId);

    const file = list.entries.find((entry) => entry.subjectId === fileId);
    expect(file).toMatchObject({
      kind: 'file',
      label: 'angebot.pdf',
      reason: 'not_own',
      screening: 'clean',
      origin: 'attachment',
      mark: null,
      workspace: { id: workspaceId },
    });
    expect(file?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(list.entries.find((entry) => entry.subjectId === appointmentId)).toMatchObject({
      kind: 'appointment',
      reason: 'calendar',
      origin: 'calendar',
      place: { databaseId: mirrorId, title: 'Kalender' },
    });
  });

  it('filters by kind, pages and refuses a confined credential', async () => {
    const files = await service.list(ownerId, { kind: 'file', state: 'all', limit: 100 });
    expect(files.entries.every((entry) => entry.kind === 'file')).toBe(true);

    const first = await service.list(ownerId, { state: 'all', limit: 1 });
    expect(first.entries).toHaveLength(1);
    expect(first.nextCursor).toBe('1');
    const second = await service.list(ownerId, {
      state: 'all',
      limit: 1,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.entries[0]?.subjectId).not.toBe(first.entries[0]?.subjectId);

    await expect(
      runWithRequestContext({ correlationId: 'test', confinedWorkspaceId: workspaceId }, () =>
        service.list(ownerId, { state: 'all', limit: 10 }),
      ),
    ).rejects.toMatchObject({ code: 'foreign_content_confined' });
  });
});

describe('"Ist sicher"', () => {
  it('is refused to every credential but the person at the browser', async () => {
    const entry = await entryOf(fileId);
    const request = {
      kind: 'file' as const,
      subjectId: fileId,
      propertyId: null,
      fingerprint: entry?.fingerprint ?? '',
    };
    const refused = [
      caller(() => ownerId, 'api_token'),
      caller(() => ownerId, 'app_token'),
      caller(() => ownerId, 'service_token', 'assistant'),
      // A run's service token, even if it claimed a person.
      caller(() => ownerId, 'service_token'),
      // An agent session over a browser cookie is still an agent.
      caller(() => ownerId, 'session', 'agent'),
    ];
    for (const who of refused) {
      await expect(service.mark(who, request)).rejects.toMatchObject({
        code: 'foreign_mark_human_only',
      });
    }
    expect(await prisma.foreignContentMark.count({ where: { subjectId: fileId } })).toBe(0);
  });

  it('marks exactly the content the person saw, for that person only', async () => {
    const entry = await entryOf(fileId);
    const marked = await service.mark(person(), {
      kind: 'file',
      subjectId: fileId,
      propertyId: null,
      fingerprint: entry?.fingerprint ?? '',
    });
    expect(marked.mark).toMatchObject({ valid: true });
    expect((await entryOf(fileId, otherId))?.mark ?? null).toBeNull();

    const row = await prisma.foreignContentMark.findFirstOrThrow({ where: { subjectId: fileId } });
    expect(row).toMatchObject({ userId: ownerId, kind: 'FILE', workspaceId });
  });

  it('refuses a fingerprint the content no longer has, and shows a changed content as lapsed', async () => {
    const before = await entryOf(fileId);
    await prisma.attachment.update({
      where: { id: fileId },
      data: { extractedText: 'Neu gelesen, mit anderem Text.', textExtractedAt: new Date() },
    });
    const after = await entryOf(fileId);
    expect(after?.fingerprint).not.toBe(before?.fingerprint);
    expect(after?.mark).toMatchObject({ valid: false });

    await expect(
      service.mark(person(), {
        kind: 'file',
        subjectId: fileId,
        propertyId: null,
        fingerprint: before?.fingerprint ?? '',
      }),
    ).rejects.toMatchObject({ code: 'foreign_mark_stale' });
  });

  it('refuses what is not foreign for the person, or not readable by them', async () => {
    const fingerprint = 'a'.repeat(64);
    for (const subjectId of [ownFileId, strangerFileId]) {
      await expect(
        service.mark(person(), { kind: 'file', subjectId, propertyId: null, fingerprint }),
      ).rejects.toMatchObject({ code: 'foreign_mark_not_foreign' });
    }
  });

  it('marks a single appointment, never its calendar', async () => {
    const entry = await entryOf(appointmentId);
    const marked = await service.mark(person(), {
      kind: 'appointment',
      subjectId: appointmentId,
      propertyId: null,
      fingerprint: entry?.fingerprint ?? '',
    });
    expect(marked.mark?.valid).toBe(true);
    // The calendar itself is not an entry, so it cannot be named.
    await expect(
      service.mark(person(), {
        kind: 'appointment',
        subjectId: mirrorId,
        propertyId: null,
        fingerprint: entry?.fingerprint ?? '',
      }),
    ).rejects.toMatchObject({ code: 'foreign_mark_not_foreign' });
  });

  it('is taken back by its person, and only theirs', async () => {
    const entry = await entryOf(appointmentId);
    const markId = entry?.mark?.id ?? '';
    await expect(service.revoke(otherId, markId)).rejects.toMatchObject({
      code: 'foreign_mark_not_found',
    });
    expect(await service.revoke(ownerId, markId)).toEqual({ revoked: true });
    expect((await entryOf(appointmentId))?.mark).toBeNull();
    await expect(service.revoke(ownerId, markId)).rejects.toMatchObject({
      code: 'foreign_mark_not_found',
    });
  });
});
