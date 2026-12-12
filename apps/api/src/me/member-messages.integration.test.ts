import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { MEMBER_MESSAGE_LIMITS, type PushDeliveryJob } from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';

import { MemberMessagesService } from './member-messages.service';

/**
 * Messages between members against the real database (issue #394, ADR-117).
 *
 * What matters is what it refuses: a stranger gets the same answer as an id
 * that does not exist, a page the recipient cannot open does not travel, a
 * device that switched the occasion off gets no job at all, and the hourly
 * limits hold.
 */
loadDotEnv();

let prisma: PrismaClient;
let service: MemberMessagesService;
const enqueued: PushDeliveryJob[] = [];

let aliceId: string;
let bobId: string;
let carolId: string;
let strangerId: string;
let teamId: string;
let aliceHomeId: string;
let teamPageId: string;
let privatePageId: string;
let sharedPageId: string;

async function page(workspaceId: string, createdById: string, title: string): Promise<string> {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title,
      type: 'PAGE',
      orderKey: generateOrderKey(null, null),
      createdById,
      updatedById: createdById,
    },
  });
  return row.id;
}

async function person(label: string, suffix: string): Promise<string> {
  return (
    await prisma.user.create({
      data: {
        email: `msg-${label}-${suffix}@exocortex.test`,
        name: label,
        emailVerified: true,
        locale: 'de',
      },
    })
  ).id;
}

async function device(userId: string, suffix: string, kinds: ('MEMBER_MESSAGE' | 'AGENT')[]) {
  await prisma.pushSubscription.create({
    data: {
      userId,
      endpoint: `https://push.example.test/${userId}-${suffix}`,
      p256dh: 'p256dh',
      auth: 'auth',
      label: 'Test',
      kinds,
    },
  });
}

const code = async (promise: Promise<unknown>): Promise<string | undefined> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
};

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const queues = {
    enqueue: (_queue: string, job: PushDeliveryJob) => {
      enqueued.push(job);
      return Promise.resolve();
    },
  } as unknown as QueueRegistry;
  service = new MemberMessagesService(
    prisma,
    queues,
    { APP_URL: 'https://exocortex.test' } as ApiEnv,
    new WorkspaceAccessService(prisma),
  );

  const suffix = Date.now().toString(36);
  aliceId = await person('Alice', suffix);
  bobId = await person('Bob', suffix);
  carolId = await person('Carol', suffix);
  strangerId = await person('Stranger', suffix);

  teamId = (
    await prisma.workspace.create({
      data: {
        name: `Msg team ${suffix}`,
        slug: `msg-team-${suffix}`,
        members: {
          create: [
            { userId: aliceId, role: 'OWNER' },
            { userId: bobId, role: 'MEMBER' },
          ],
        },
      },
    })
  ).id;
  aliceHomeId = (
    await prisma.workspace.create({
      data: {
        name: `Msg home ${suffix}`,
        slug: `msg-home-${suffix}`,
        members: { create: { userId: aliceId, role: 'OWNER' } },
      },
    })
  ).id;
  teamPageId = await page(teamId, aliceId, 'Teamseite');
  privatePageId = await page(aliceHomeId, aliceId, 'Privat');
  sharedPageId = await page(aliceHomeId, aliceId, 'Für Carol');
  await prisma.documentShare.create({
    data: {
      workspaceId: aliceHomeId,
      documentId: sharedPageId,
      kind: 'USER',
      granteeId: carolId,
      createdById: aliceId,
    },
  });

  await device(bobId, 'a', ['MEMBER_MESSAGE', 'AGENT']);
  await device(carolId, 'a', ['AGENT']);
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [teamId, aliceHomeId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [aliceId, bobId, carolId, strangerId] } } });
  await prisma.$disconnect();
});

describe('member messages', () => {
  it('lists a shared workspace and a page share, nobody else and never oneself', async () => {
    const { recipients } = await service.recipients(aliceId);
    expect(recipients).toEqual([
      { userId: bobId, name: 'Bob', connection: 'workspace' },
      { userId: carolId, name: 'Carol', connection: 'share' },
    ]);
    // A share connects both ways.
    expect((await service.recipients(carolId)).recipients.map((entry) => entry.userId)).toEqual([
      aliceId,
    ]);
  });

  it('answers a stranger, oneself and an unknown id alike', async () => {
    const message = { title: 'Hallo', body: 'Test' };
    expect(await code(service.send(aliceId, { ...message, recipientId: strangerId }))).toBe(
      'not_found',
    );
    expect(await code(service.send(aliceId, { ...message, recipientId: aliceId }))).toBe(
      'not_found',
    );
    expect(await code(service.send(aliceId, { ...message, recipientId: 'nobody-at-all' }))).toBe(
      'not_found',
    );
    expect(enqueued).toHaveLength(0);
  });

  it('names the sender in the title and keeps a link the recipient may open', async () => {
    const result = await service.send(aliceId, {
      recipientId: bobId,
      title: 'Kurz',
      body: 'Schau mal.',
      documentId: teamPageId,
    });
    expect(result).toEqual({
      queued: true,
      linkIncluded: true,
      remainingForRecipient: MEMBER_MESSAGE_LIMITS.perPairPerHour - 1,
    });
    const job = enqueued.at(-1);
    expect(job?.kind).toBe('MEMBER_MESSAGE');
    expect(job?.userId).toBe(bobId);
    expect(job?.notification.title).toBe('Alice schreibt: Kurz');
    expect(job?.notification.url).toBe(
      `https://exocortex.test/arbeitsbereich/${teamId}/seite/${teamPageId}`,
    );
  });

  it('drops a link the recipient may not open, and refuses one the sender cannot', async () => {
    const result = await service.send(aliceId, {
      recipientId: bobId,
      title: 'Privat',
      body: 'Ohne Link.',
      documentId: privatePageId,
    });
    expect(result.linkIncluded).toBe(false);
    expect(enqueued.at(-1)?.notification.url).toBeNull();

    expect(
      await code(
        service.send(bobId, {
          recipientId: aliceId,
          title: 'Fremd',
          body: 'Seite, die Bob nicht sieht.',
          documentId: privatePageId,
        }),
      ),
    ).toBe('not_found');
  });

  it('opens a shared page in the shared view', async () => {
    await prisma.pushSubscription.updateMany({
      where: { userId: carolId },
      data: { kinds: ['MEMBER_MESSAGE'] },
    });
    await service.send(aliceId, {
      recipientId: carolId,
      title: 'Geteilt',
      body: 'Hier.',
      documentId: sharedPageId,
    });
    expect(enqueued.at(-1)?.notification.url).toBe(
      `https://exocortex.test/geteilt/${sharedPageId}`,
    );
  });

  it('queues nothing when no device of the recipient listens', async () => {
    await prisma.pushSubscription.updateMany({
      where: { userId: carolId },
      data: { kinds: ['AGENT'] },
    });
    const before = enqueued.length;
    const result = await service.send(aliceId, { recipientId: carolId, title: 'Still', body: 'x' });
    expect(result.queued).toBe(false);
    expect(enqueued).toHaveLength(before);
  });

  it('refuses the eleventh message to one person within the hour', async () => {
    const sent = await prisma.memberMessage.count({
      where: { senderId: aliceId, recipientId: bobId },
    });
    for (let index = sent; index < MEMBER_MESSAGE_LIMITS.perPairPerHour; index += 1) {
      await service.send(aliceId, { recipientId: bobId, title: `Nr. ${index}`, body: 'x' });
    }
    expect(
      await code(service.send(aliceId, { recipientId: bobId, title: 'Zu viel', body: 'x' })),
    ).toBe('rate_limited');
    // Another person is still reachable: the pair limit is not the sender's.
    await expect(
      service.send(aliceId, { recipientId: carolId, title: 'Noch', body: 'x' }),
    ).resolves.toMatchObject({ queued: false });
  });

  it('counts an hour, not forever', async () => {
    await prisma.memberMessage.updateMany({
      where: { senderId: aliceId },
      data: { sentAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    });
    await expect(
      service.send(aliceId, { recipientId: bobId, title: 'Wieder', body: 'x' }),
    ).resolves.toMatchObject({ queued: true });
  });
});
