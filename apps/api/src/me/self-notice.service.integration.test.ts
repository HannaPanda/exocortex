import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { SELF_NOTICE_LIMITS } from '@exocortex/contracts';
import {
  createPrismaClient,
  type PrismaClient,
  setNotificationPreference,
} from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { SelfNoticeService } from './self-notice.service';

/**
 * A message to oneself against the real database (issue #211, ADR-135
 * addendum): the receipts table and its hourly limits under the advisory
 * lock, the device and the chat chosen by the person's own answers, and a
 * delivery that names the owner and never a chat.
 */
loadDotEnv();

let prisma: PrismaClient;
let service: SelfNoticeService;
const enqueued: { queue: string; payload: unknown }[] = [];
const suffix = Date.now().toString(36);
let ownerId: string;
let otherId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const queues = {
    enqueue: async (queue: string, payload: unknown) => {
      enqueued.push({ queue, payload });
    },
  } as unknown as QueueRegistry;
  const env = {
    APP_URL: 'https://exo.example',
    TELEGRAM_WEBHOOK_SECRET: 's'.repeat(40),
  } as unknown as ApiEnv;
  service = new SelfNoticeService(prisma, queues, env);
  const [owner, other] = await Promise.all(
    ['owner', 'other'].map((label) =>
      prisma.user.create({
        data: {
          email: `self-notice-${label}-${suffix}@exocortex.test`,
          name: label,
          emailVerified: true,
        },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  await prisma.pushSubscription.createMany({
    data: [
      {
        userId: ownerId,
        endpoint: `https://push.example.test/${ownerId}-agent`,
        p256dh: 'p256dh',
        auth: 'auth',
        label: 'Telefon',
        kinds: ['AGENT'],
      },
      {
        userId: ownerId,
        endpoint: `https://push.example.test/${ownerId}-quiet`,
        p256dh: 'p256dh',
        auth: 'auth',
        label: 'Rechner',
        kinds: ['CALENDAR'],
      },
      {
        userId: otherId,
        endpoint: `https://push.example.test/${otherId}-agent`,
        p256dh: 'p256dh',
        auth: 'auth',
        label: 'Fremd',
        kinds: ['AGENT'],
      },
    ],
  });
  const base = 700_000_000 + Math.floor(Math.random() * 9_999_999);
  await prisma.channelBinding.createMany({
    data: [ownerId, otherId].map((userId, index) => ({
      userId,
      channel: 'TELEGRAM' as const,
      externalUserId: `${base + index}`,
      externalChatId: `${base + index}`,
    })),
  });
});

afterAll(async () => {
  await prisma.channelDelivery.deleteMany({ where: { userId: { in: [ownerId, otherId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  await prisma.$disconnect();
});

describe('SelfNoticeService against the database', () => {
  it('reaches the owner’s listening device and linked chat, and nobody else', async () => {
    enqueued.length = 0;
    const answer = await service.send(ownerId, 'token:first', {
      title: 'Test',
      body: 'Nur ein Test.',
    });
    expect(answer.channels).toEqual({ PUSH: 1, TELEGRAM: 1 });
    const deliveries = await prisma.channelDelivery.findMany({
      where: { userId: { in: [ownerId, otherId] } },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      userId: ownerId,
      kind: 'notice_self',
      externalChatId: null,
      status: 'PENDING',
    });
    expect(enqueued.map((job) => job.queue).sort()).toEqual(['channel-delivery', 'push']);
    expect(enqueued.find((job) => job.queue === 'push')?.payload).toMatchObject({
      userId: ownerId,
      selfNoticeId: answer.id,
    });

    // What became of it: pending on both until the worker answers, then
    // read from the delivery for the chat.
    const before = await service.status(ownerId, answer.id);
    expect(before).toMatchObject({ status: 'pending', settled: false });
    expect(before.targets.map((target) => [target.channel, target.status])).toEqual([
      ['PUSH', 'pending'],
      ['TELEGRAM', 'pending'],
    ]);
    await prisma.channelDelivery.update({
      where: { id: deliveries[0]!.id },
      data: { status: 'SENT', sentAt: new Date() },
    });
    expect(await service.status(ownerId, answer.id)).toMatchObject({
      status: 'sent',
      settled: false,
      counts: { pending: 1, sent: 1, failed: 0, dropped: 0 },
    });
    // Nobody else learns that it exists.
    await expect(service.status(otherId, answer.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('answers failed, no_channel, when nobody listened', async () => {
    await setNotificationPreference(prisma, otherId, 'AGENT', 'TELEGRAM', 'OFF');
    await prisma.pushSubscription.deleteMany({ where: { userId: otherId } });
    const answer = await service.send(otherId, 'token:quiet', { title: 'Leer', body: 'Leer.' });
    expect(answer.total).toBe(0);
    expect(await service.status(otherId, answer.id)).toMatchObject({
      status: 'failed',
      settled: true,
      error: 'no_channel',
      targets: [],
    });
    await setNotificationPreference(prisma, otherId, 'AGENT', 'TELEGRAM', 'IMMEDIATE');
  });

  it('leaves the chat out once the person switched AGENT off for Telegram', async () => {
    await setNotificationPreference(prisma, ownerId, 'AGENT', 'TELEGRAM', 'OFF');
    const answer = await service.send(ownerId, 'token:first', { title: 'Test', body: 'Zwei.' });
    expect(answer.channels).toEqual({ PUSH: 1, TELEGRAM: 0 });
    await setNotificationPreference(prisma, ownerId, 'AGENT', 'TELEGRAM', 'IMMEDIATE');
  });

  it('holds one credential to its hourly limit, and the next one to the person’s', async () => {
    const already = await prisma.selfNotice.count({
      where: { userId: ownerId, credential: 'token:first' },
    });
    await prisma.selfNotice.createMany({
      data: Array.from({ length: SELF_NOTICE_LIMITS.perCredentialPerHour - already }, () => ({
        userId: ownerId,
        credential: 'token:first',
      })),
    });
    await expect(
      service.send(ownerId, 'token:first', { title: 'Zu viel', body: 'Zu viel.' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });

    const second = await service.send(ownerId, 'token:second', { title: 'Ok', body: 'Ok.' });
    expect(second.remainingThisHour).toBe(
      SELF_NOTICE_LIMITS.perPersonPerHour - SELF_NOTICE_LIMITS.perCredentialPerHour - 1,
    );

    await prisma.selfNotice.createMany({
      data: Array.from({ length: second.remainingThisHour }, () => ({
        userId: ownerId,
        credential: 'token:third',
      })),
    });
    await expect(
      service.send(ownerId, 'token:fourth', { title: 'Zu viel', body: 'Zu viel.' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('forgets receipts older than a day on the next send', async () => {
    await prisma.selfNotice.create({
      data: {
        userId: otherId,
        credential: 'token:old',
        sentAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      },
    });
    await service.send(otherId, 'token:new', { title: 'Neu', body: 'Neu.' });
    expect(
      await prisma.selfNotice.count({ where: { userId: otherId, credential: 'token:old' } }),
    ).toBe(0);
    expect(
      await prisma.selfNotice.count({ where: { userId: otherId, credential: 'token:new' } }),
    ).toBe(1);
  });
});
