import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { type Settings, settingsSchema } from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { type RedisEventBus } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { type MaintenanceContext } from './context';
import { applyRetention } from './retention';
import { pruneSnapshots } from './snapshots';

/**
 * The retention periods against a real database (issue #150 stage 3,
 * ADR-132). For every kind the same three questions: the default (every
 * period 0) deletes nothing, a period of five days deletes exactly what is
 * older than that and nothing younger, and a second run changes nothing. The
 * storage is a map, the event bus a recorded function.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const byText = (a: string | undefined, b: string | undefined): number =>
  (a ?? '').localeCompare(b ?? '');
const ago = (days: number): Date => new Date(Date.now() - days * DAY_MS);

let prisma: PrismaClient;
const stored = new Map<string, Buffer>();
const storage = {
  deleteObject: async (input: { key: string }) => {
    stored.delete(input.key);
  },
} as unknown as ObjectStorage;
const publish = vi.fn(async () => {});
const logged: { message: string; fields: Record<string, unknown> }[] = [];

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
let counter = 0;
const unique = (label: string): string => `${label}-${suffix}-${(counter += 1)}`;

function context(overrides: Partial<Settings>, workspaceId: string | null): MaintenanceContext {
  const settings = settingsSchema.parse(overrides);
  return {
    prisma,
    storage,
    bus: { publish } as unknown as RedisEventBus,
    settings: async () => settings,
    payload: { task: 'apply-retention', correlationId: 'retention-test', workspaceId },
    logger: {
      info: (message: string, fields: Record<string, unknown> = {}) =>
        logged.push({ message, fields }),
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    },
    reportProgress: async () => {},
  } as unknown as MaintenanceContext;
}

const ALL_FIVE: Partial<Settings> = {
  'retention.expiredSessionDays': 5,
  'retention.revokedAccessDays': 5,
  'retention.auditLogDays': 5,
  'retention.deletionReceiptDays': 5,
  'retention.outboxDays': 5,
  'retention.aiRunEventDays': 5,
  'retention.inactiveChatDays': 5,
  'retention.trashDays': 5,
  'retention.deletedFileDays': 5,
};

let userId: string;
let workspaceId: string;
const old: Record<string, string> = {};
const young: Record<string, string> = {};

async function page(title: string, archivedAt: Date | null, parentId: string | null = null) {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      parentId,
      type: 'PAGE',
      title,
      orderKey: generateOrderKey(null, null),
      createdById: userId,
      updatedById: userId,
      archivedAt,
    },
  });
  return row.id;
}

async function file(input: {
  documentId?: string;
  conversationId?: string;
  deletedAt?: Date;
  /** In the trash with everything it had (issue #413). */
  restorable?: boolean;
}) {
  const key = `retention-test/${unique('object')}`;
  stored.set(key, Buffer.from('bytes'));
  const row = await prisma.attachment.create({
    data: {
      workspaceId,
      documentId: input.documentId ?? null,
      conversationId: input.conversationId ?? null,
      filename: 'datei.pdf',
      mimeType: 'application/pdf',
      byteSize: 5,
      storageKey: key,
      createdById: userId,
      deletedAt: input.deletedAt ?? null,
      restorable: input.restorable ?? false,
      extractedText: 'what the file said',
    },
  });
  return { id: row.id, key };
}

/**
 * Which of the seeded rows still exist. Expired verification values are not
 * asked about: Better Auth itself deletes every expired one whenever it looks
 * a value up, and the API's tests do that beside this file at any moment.
 */
async function surviving() {
  const has = async (count: Promise<number>) => (await count) > 0;
  return {
    oldSession: await has(prisma.session.count({ where: { id: old.session } })),
    youngSession: await has(prisma.session.count({ where: { id: young.session } })),
    oldToken: await has(prisma.apiToken.count({ where: { id: old.token } })),
    youngToken: await has(prisma.apiToken.count({ where: { id: young.token } })),
    liveToken: await has(prisma.apiToken.count({ where: { id: young.liveToken } })),
    oldShare: await has(prisma.documentShare.count({ where: { id: old.share } })),
    liveShare: await has(prisma.documentShare.count({ where: { id: young.share } })),
    oldAudit: await has(prisma.auditLog.count({ where: { id: old.audit } })),
    youngAudit: await has(prisma.auditLog.count({ where: { id: young.audit } })),
    oldReceipt: await has(prisma.accountDeletion.count({ where: { id: old.receipt } })),
    youngReceipt: await has(prisma.accountDeletion.count({ where: { id: young.receipt } })),
    openDeletion: await has(prisma.accountDeletion.count({ where: { id: young.openDeletion } })),
    oldOutbox: await has(prisma.outboxEvent.count({ where: { id: old.outbox } })),
    youngOutbox: await has(prisma.outboxEvent.count({ where: { id: young.outbox } })),
    waitingOutbox: await has(prisma.outboxEvent.count({ where: { id: young.waitingOutbox } })),
    oldRunEvent: await has(prisma.aiRunEvent.count({ where: { id: old.runEvent } })),
    youngRunEvent: await has(prisma.aiRunEvent.count({ where: { id: young.runEvent } })),
    run: await has(prisma.aiRun.count({ where: { id: young.run } })),
    oldChat: await has(prisma.aiConversation.count({ where: { id: old.chat } })),
    youngChat: await has(prisma.aiConversation.count({ where: { id: young.chat } })),
    oldChatObject: stored.has(old.chatFileKey as string),
    oldTrash: await has(prisma.document.count({ where: { id: old.trash } })),
    oldTrashChild: await has(prisma.document.count({ where: { id: old.trashChild } })),
    oldTrashObject: stored.has(old.trashFileKey as string),
    youngTrash: await has(prisma.document.count({ where: { id: young.trash } })),
    livePage: await has(prisma.document.count({ where: { id: young.page } })),
    oldDeletedFileObject: stored.has(old.deletedFileKey as string),
    youngDeletedFileObject: stored.has(young.deletedFileKey as string),
    oldDeletedFile: await has(prisma.attachment.count({ where: { id: old.deletedFile } })),
    youngDeletedFile: await has(prisma.attachment.count({ where: { id: young.deletedFile } })),
    liveFile: await has(prisma.attachment.count({ where: { id: young.liveFile } })),
  };
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: loadWorkerEnv().DATABASE_URL });
  userId = (
    await prisma.user.create({
      data: { email: `${unique('retention')}@exocortex.test`, name: 'Frist', emailVerified: true },
    })
  ).id;
  const slug = unique('retention').toLowerCase();
  workspaceId = (
    await prisma.workspace.create({
      data: { name: slug, slug, members: { create: { userId, role: 'OWNER' } } },
    })
  ).id;

  for (const [bag, days] of [
    [old, 10],
    [young, 1],
  ] as const) {
    bag.session = (
      await prisma.session.create({
        data: { userId, token: unique('session'), expiresAt: ago(days) },
      })
    ).id;
    bag.verification = (
      await prisma.verification.create({
        data: { identifier: unique('verify'), value: 'v', expiresAt: ago(days) },
      })
    ).id;
    bag.token = (
      await prisma.apiToken.create({
        data: {
          userId,
          name: 'alt',
          tokenHash: unique('hash'),
          prefix: 'exo_x',
          revokedAt: ago(days),
        },
      })
    ).id;
    bag.audit = (
      await prisma.auditLog.create({
        data: {
          workspaceId,
          actorId: userId,
          action: 'workspace.member_added',
          targetType: 'workspace',
          targetId: workspaceId,
          correlationId: 'retention-test',
          createdAt: ago(days),
        },
      })
    ).id;
    bag.receipt = (
      await prisma.accountDeletion.create({
        data: {
          userId: unique('gone'),
          origin: 'ADMIN',
          status: 'DONE',
          requestedAt: ago(days + 7),
          scheduledFor: ago(days),
          finishedAt: ago(days),
          correlationId: 'retention-test',
        },
      })
    ).id;
    bag.outbox = (
      await prisma.outboxEvent.create({
        data: {
          workspaceId,
          type: 'document.updated',
          payload: { documentId: 'x' },
          correlationId: 'retention-test',
          createdAt: ago(days),
          processedAt: ago(days),
        },
      })
    ).id;
  }

  young.liveToken = (
    await prisma.apiToken.create({
      data: { userId, name: 'aktiv', tokenHash: unique('hash'), prefix: 'exo_y' },
    })
  ).id;
  young.openDeletion = (
    await prisma.accountDeletion.create({
      data: {
        userId: unique('waiting'),
        origin: 'ADMIN',
        requestedAt: ago(30),
        scheduledFor: ago(20),
        correlationId: 'retention-test',
      },
    })
  ).id;
  young.waitingOutbox = (
    await prisma.outboxEvent.create({
      data: {
        workspaceId,
        type: 'document.updated',
        payload: { documentId: 'y' },
        correlationId: 'retention-test',
        createdAt: ago(10),
      },
    })
  ).id;

  young.page = await page('Lebendige Seite', null);
  old.share = (
    await prisma.documentShare.create({
      data: {
        workspaceId,
        documentId: young.page,
        kind: 'PUBLIC_LINK',
        tokenHash: unique('link'),
        createdById: userId,
        revokedAt: ago(10),
      },
    })
  ).id;
  young.share = (
    await prisma.documentShare.create({
      data: {
        workspaceId,
        documentId: young.page,
        kind: 'PUBLIC_LINK',
        tokenHash: unique('link'),
        createdById: userId,
      },
    })
  ).id;

  young.run = (
    await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: userId,
        status: 'COMPLETED',
        provider: 'openrouter',
        model: 'vendor/model',
        messages: [],
        createdAt: ago(10),
      },
    })
  ).id;
  old.runEvent = (
    await prisma.aiRunEvent.create({
      data: { runId: young.run, sequence: 1, kind: 'turn', at: ago(10) },
    })
  ).id;
  young.runEvent = (
    await prisma.aiRunEvent.create({
      data: { runId: young.run, sequence: 2, kind: 'turn', at: ago(1) },
    })
  ).id;

  old.chat = (
    await prisma.aiConversation.create({
      data: {
        workspaceId,
        createdById: userId,
        title: 'Alter Chat',
        lastMessageAt: ago(10),
        messages: { create: { role: 'USER', content: 'Hallo' } },
      },
    })
  ).id;
  const chatFile = await file({ conversationId: old.chat });
  old.chatFileKey = chatFile.key;
  old.chatRun = (
    await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: userId,
        conversationId: old.chat,
        status: 'COMPLETED',
        provider: 'openrouter',
        model: 'vendor/model',
        messages: [{ role: 'user', content: 'Hallo' }],
        resultText: 'Antwort',
      },
    })
  ).id;
  young.chat = (
    await prisma.aiConversation.create({
      data: { workspaceId, createdById: userId, title: 'Neuer Chat', lastMessageAt: ago(1) },
    })
  ).id;

  old.trash = await page('Alter Papierkorb', ago(10));
  old.trashChild = await page('Unterseite im Papierkorb', ago(10), old.trash);
  old.trashFileKey = (await file({ documentId: old.trashChild })).key;
  young.trash = await page('Frischer Papierkorb', ago(1));

  const trashed = await file({ documentId: young.page, deletedAt: ago(10), restorable: true });
  old.deletedFile = trashed.id;
  old.deletedFileKey = trashed.key;
  const recent = await file({ documentId: young.page, deletedAt: ago(1), restorable: true });
  young.deletedFile = recent.id;
  young.deletedFileKey = recent.key;
  young.liveFile = (await file({ documentId: young.page })).id;
});

afterAll(async () => {
  await prisma.accountDeletion.deleteMany({ where: { correlationId: 'retention-test' } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.verification.deleteMany({
    where: {
      id: {
        in: [old.verification, young.verification].filter((id): id is string => id !== undefined),
      },
    },
  });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('apply-retention (issue #150 stage 3)', () => {
  it('deletes nothing with the default, where every period is 0', async () => {
    const before = await surviving();
    await applyRetention(context({}, null));

    expect(await surviving()).toEqual(before);
    expect(Object.values(before).every(Boolean)).toBe(true);
    const line = logged.findLast((entry) => entry.message === 'Retention applied');
    expect(line?.fields.deleted).toBe(0);
  });

  it('with five days deletes exactly what is older than that', async () => {
    publish.mockClear();
    await applyRetention(context(ALL_FIVE, null));

    expect(await surviving()).toEqual({
      oldSession: false,
      youngSession: true,
      oldToken: false,
      youngToken: true,
      liveToken: true,
      oldShare: false,
      liveShare: true,
      oldAudit: false,
      youngAudit: true,
      oldReceipt: false,
      youngReceipt: true,
      openDeletion: true,
      oldOutbox: false,
      youngOutbox: true,
      waitingOutbox: true,
      oldRunEvent: false,
      youngRunEvent: true,
      run: true,
      oldChat: false,
      youngChat: true,
      oldChatObject: false,
      oldTrash: false,
      oldTrashChild: false,
      oldTrashObject: false,
      youngTrash: true,
      livePage: true,
      oldDeletedFileObject: false,
      youngDeletedFileObject: true,
      oldDeletedFile: false,
      youngDeletedFile: true,
      liveFile: true,
    });

    // The chat's run stays in the ledger, detached and without its text.
    const chatRun = await prisma.aiRun.findUniqueOrThrow({ where: { id: old.chatRun } });
    expect(chatRun.conversationId).toBeNull();
    expect(chatRun.resultText).toBeNull();
    expect(chatRun.payloadsPrunedAt).not.toBeNull();

    // The trash went the way "Endgültig löschen" goes: audited and announced.
    const audit = await prisma.auditLog.findFirst({
      where: { workspaceId, action: 'document.deleted', targetId: old.trash },
    });
    expect(audit?.actorId).toBeNull();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'document.deleted', workspaceId }),
    );
  });

  it('changes nothing on a second run', async () => {
    const before = await surviving();
    await applyRetention(context(ALL_FIVE, null));

    expect(await surviving()).toEqual(before);
    const line = logged.findLast((entry) => entry.message === 'Retention applied');
    expect(line?.fields.deleted).toBe(0);
  });
});

describe('prune-snapshots with a weekly limit (issue #150 stage 3)', () => {
  let documentId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    documentId = await page('Seite mit Geschichte', null);
    for (const [name, days, reason] of [
      ['ancient', 600, 'SCHEDULED'],
      ['old', 500, 'SCHEDULED'],
      ['manual', 550, 'MANUAL'],
      ['newest', 400, 'SCHEDULED'],
    ] as const) {
      ids[name] = (
        await prisma.documentSnapshot.create({
          data: {
            documentId,
            yjsState: Buffer.from([0, 0]),
            reason,
            createdById: userId,
            createdAt: ago(days),
          },
        })
      ).id;
    }
  });

  const left = async () =>
    (
      await prisma.documentSnapshot.findMany({
        where: { documentId },
        select: { id: true },
      })
    )
      .map((row) => row.id)
      .sort(byText);

  it('keeps every weekly version by default', async () => {
    await pruneSnapshots(context({}, workspaceId));
    expect(await left()).toEqual(Object.values(ids).sort(byText));
  });

  it('deletes weekly versions past the limit, never the newest or a manual one', async () => {
    await pruneSnapshots(context({ 'retention.weeklySnapshotDays': 450 }, workspaceId));
    expect(await left()).toEqual([ids.manual, ids.newest].sort(byText));

    await pruneSnapshots(context({ 'retention.weeklySnapshotDays': 450 }, workspaceId));
    expect(await left()).toEqual([ids.manual, ids.newest].sort(byText));
  });
});
