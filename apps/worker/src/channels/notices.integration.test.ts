import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import {
  createPrismaClient,
  type PrismaClient,
  setNotificationPreference,
  telegramNoticeRecipients,
} from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { notifyChannelAttention } from '../processors/maintenance-tasks/channel-attention';
import { type MaintenanceContext } from '../processors/maintenance-tasks/context';
import { tellHostAlerts } from '../processors/maintenance-tasks/operations';

/**
 * Telegram as a notification channel, against the database (issue #211,
 * ADR-135): who a notice reaches, that a question is announced once, and
 * that a host alert is claimed by exactly one side.
 */
loadDotEnv();

const logger = createLogger({ name: 'notices-test', level: 'silent' });
let prisma: PrismaClient;
let personId: string;
let adminId: string;
let strangerId: string;
let workspaceId: string;
const suffix = Date.now().toString(36);
const enqueue = vi.fn(async () => 'job');

function context(): MaintenanceContext {
  return {
    prisma,
    queues: { enqueue } as unknown as QueueRegistry,
    appUrl: 'https://example.test',
    payload: { task: 'notify-channel-attention', correlationId: 'c1', workspaceId: null },
    logger,
    reportProgress: async () => undefined,
  } as unknown as MaintenanceContext;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const [person, admin, stranger, workspace] = await Promise.all([
    prisma.user.create({
      data: { email: `notice-p-${suffix}@exocortex.test`, name: 'Person', emailVerified: true },
    }),
    prisma.user.create({
      data: {
        email: `notice-a-${suffix}@exocortex.test`,
        name: 'Admin',
        emailVerified: true,
        role: 'ADMIN',
      },
    }),
    prisma.user.create({
      data: { email: `notice-s-${suffix}@exocortex.test`, name: 'Fremd', emailVerified: true },
    }),
    prisma.workspace.create({ data: { name: `Notiz ${suffix}`, slug: `notiz-${suffix}` } }),
  ]);
  personId = person.id;
  adminId = admin.id;
  strangerId = stranger.id;
  workspaceId = workspace.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: personId, role: 'OWNER' } });
  const base = 800_000_000 + Math.floor(Math.random() * 9_999_999);
  await prisma.channelBinding.createMany({
    data: [
      {
        userId: personId,
        channel: 'TELEGRAM',
        externalUserId: `${base}`,
        externalChatId: `${base}`,
      },
      {
        userId: adminId,
        channel: 'TELEGRAM',
        externalUserId: `${base + 1}`,
        externalChatId: `${base + 1}`,
      },
    ],
  });
});

afterAll(async () => {
  const users = [personId, adminId, strangerId];
  await prisma.channelDelivery.deleteMany({ where: { userId: { in: users } } });
  await prisma.hostAlert.deleteMany({ where: { subject: { contains: suffix } } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('Telegram notices', () => {
  it('reach a linked, unlocked person only where the pair is on', async () => {
    expect(await telegramNoticeRecipients(prisma, [personId, strangerId], 'ATTENTION')).toEqual([
      personId,
    ]);
    expect(await telegramNoticeRecipients(prisma, [personId], 'AI_RUN')).toEqual([]);
    await setNotificationPreference(prisma, personId, 'AI_RUN', 'TELEGRAM', 'IMMEDIATE');
    expect(await telegramNoticeRecipients(prisma, [personId], 'AI_RUN')).toEqual([personId]);
    await setNotificationPreference(prisma, personId, 'ATTENTION', 'TELEGRAM', 'OFF');
    expect(await telegramNoticeRecipients(prisma, [personId], 'ATTENTION')).toEqual([]);
    await setNotificationPreference(prisma, personId, 'ATTENTION', 'TELEGRAM', 'IMMEDIATE');
  });

  it('announces a question once, and only to the person it is addressed to', async () => {
    const item = await prisma.attentionItem.create({
      data: {
        workspaceId,
        kind: 'INFORMATION',
        title: `Welche Farbe ${suffix}?`,
        recipientId: personId,
        raisedByKind: 'AGENT',
      },
    });
    const forAll = await prisma.attentionItem.create({
      data: { workspaceId, kind: 'INFORMATION', title: 'Für alle', raisedByKind: 'AGENT' },
    });
    await notifyChannelAttention(context());
    await notifyChannelAttention(context());
    const rows = await prisma.channelDelivery.findMany({
      where: {
        idempotencyKey: { in: [`notice-attention-${item.id}`, `notice-attention-${forAll.id}`] },
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: personId,
      kind: 'notice_attention',
      subjectId: item.id,
      text: null,
    });
  });

  it('lets the worker or the fallback claim a host alert, never both', async () => {
    const taken = await prisma.hostAlert.create({
      data: { source: 'ci_red', subject: `Commit ${suffix}` },
    });
    const fallenBack = await prisma.hostAlert.create({
      data: {
        source: 'ci_green',
        subject: `Commit ${suffix} grün`,
        claimedAt: new Date(),
        claimedBy: 'fallback',
      },
    });
    await tellHostAlerts(context());
    const row = await prisma.hostAlert.findUniqueOrThrow({ where: { id: taken.id } });
    expect(row.claimedBy).toBe('worker');
    expect(row.queued).toBeGreaterThanOrEqual(1);
    const deliveries = await prisma.channelDelivery.findMany({
      where: { idempotencyKey: { startsWith: `notice-host-${taken.id}-` } },
    });
    // The admin's chat, not the person's, and the sentence names the commit.
    expect(deliveries.map((delivery) => delivery.userId)).toContain(adminId);
    expect(deliveries.map((delivery) => delivery.userId)).not.toContain(personId);
    expect(deliveries.find((delivery) => delivery.userId === adminId)?.text).toContain(suffix);
    expect(
      await prisma.channelDelivery.count({
        where: { idempotencyKey: { startsWith: `notice-host-${fallenBack.id}-` } },
      }),
    ).toBe(0);
  });
});
