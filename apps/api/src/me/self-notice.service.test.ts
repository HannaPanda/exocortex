import { describe, expect, it } from 'vitest';

import { type ApiEnv } from '@exocortex/config';
import { SELF_NOTICE_LIMITS, selfNoticeRequestSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { type AuthenticatedRequest } from '../auth/session.guard';
import { AppError } from '../common/app-error';

import { selfNoticeCredential } from './self-notice.controller';
import {
  cutForPush,
  selfNoticeLimitExceeded,
  SelfNoticeService,
  selfNoticeTargetOf,
} from './self-notice.service';

/** A message to oneself (issue #211), without a database. */

interface World {
  devices: number;
  linked: boolean;
  telegramMode?: 'OFF' | 'IMMEDIATE';
  sentByCredential?: number;
  sentByPerson?: number;
  bot?: boolean;
}

function harness(world: World) {
  const jobs: { queue: string; payload: Record<string, unknown> }[] = [];
  const deliveries: Record<string, unknown>[] = [];
  const receipts: Record<string, unknown>[] = [];
  const tx = {
    $executeRaw: async () => 1,
    selfNotice: {
      deleteMany: async () => ({ count: 0 }),
      count: async (args: { where: { credential?: string } }) =>
        args.where.credential === undefined
          ? (world.sentByPerson ?? 0)
          : (world.sentByCredential ?? 0),
      create: async (args: { data: Record<string, unknown> }) => {
        receipts.push(args.data);
        return { id: `notice-${receipts.length}` };
      },
    },
  };
  const targets: Record<string, unknown>[] = [];
  const prisma = {
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    pushSubscription: {
      findMany: async (args: { where: { userId: string } }) =>
        args.where.userId === 'owner'
          ? Array.from({ length: world.devices }, (_, index) => ({ id: `device-${index + 1}` }))
          : [],
    },
    selfNoticeTarget: {
      createMany: async (args: { data: Record<string, unknown>[] }) => {
        targets.push(...args.data);
        return { count: args.data.length };
      },
    },
    channelBinding: {
      findMany: async (args: { where: { userId: { in: string[] } } }) =>
        world.linked && args.where.userId.in.includes('owner') ? [{ userId: 'owner' }] : [],
    },
    notificationPreference: {
      findMany: async () =>
        world.telegramMode === undefined ? [] : [{ userId: 'owner', mode: world.telegramMode }],
    },
    channelDelivery: {
      create: async (args: { data: Record<string, unknown> }) => {
        deliveries.push(args.data);
        return { id: `delivery-${deliveries.length}` };
      },
    },
  } as unknown as PrismaClient;
  const queues = {
    enqueue: async (queue: string, payload: Record<string, unknown>) => {
      jobs.push({ queue, payload });
    },
  } as unknown as QueueRegistry;
  const env = {
    APP_URL: 'https://exo.example',
    TELEGRAM_WEBHOOK_SECRET: world.bot === false ? undefined : 's'.repeat(40),
  } as unknown as ApiEnv;
  return {
    service: new SelfNoticeService(prisma, queues, env),
    jobs,
    deliveries,
    receipts,
    targets,
  };
}

const message = { title: 'CI rot', body: 'Commit abc: <b>kaputt</b> & *fett*' };

describe('SelfNoticeService', () => {
  it('reaches the devices and the chat that listen to AGENT, and counts each channel', async () => {
    const { service, jobs, deliveries, receipts, targets } = harness({ devices: 2, linked: true });
    const answer = await service.send('owner', 'token:t1', { ...message, url: '/admin' });

    expect(answer).toEqual({
      id: 'notice-1',
      channels: { PUSH: 2, TELEGRAM: 1 },
      total: 3,
      remainingThisHour: SELF_NOTICE_LIMITS.perCredentialPerHour - 1,
    });
    expect(receipts).toEqual([{ userId: 'owner', credential: 'token:t1' }]);
    const push = jobs.find((job) => job.queue === 'push');
    expect(push?.payload).toMatchObject({
      userId: 'owner',
      kind: 'AGENT',
      selfNoticeId: 'notice-1',
      notification: { title: 'CI rot', url: 'https://exo.example/admin' },
    });
    // One pending target per device, answered by the worker; the chat's
    // target travels with its delivery.
    expect(targets).toEqual([
      { selfNoticeId: 'notice-1', channel: 'PUSH', deviceId: 'device-1' },
      { selfNoticeId: 'notice-1', channel: 'PUSH', deviceId: 'device-2' },
    ]);
    // The chat is never named: the delivery names the owner, and the worker
    // reads the chat from their link when it sends.
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      channel: 'TELEGRAM',
      userId: 'owner',
      kind: 'notice_self',
      selfNoticeTarget: { create: { selfNoticeId: 'notice-1', channel: 'TELEGRAM' } },
    });
    expect(deliveries[0]).not.toHaveProperty('externalChatId');
    // Raw words: escaping is the worker's, when it builds the message.
    expect(JSON.parse(String(deliveries[0]?.text))).toEqual({
      title: 'CI rot',
      body: message.body,
      url: 'https://exo.example/admin',
    });
    expect(jobs.some((job) => job.queue === 'channel-delivery')).toBe(true);
  });

  it('says zero when nobody listens, so a script can fall back', async () => {
    const { service, jobs } = harness({ devices: 0, linked: false });
    const answer = await service.send('owner', 'token:t1', message);
    expect(answer.channels).toEqual({ PUSH: 0, TELEGRAM: 0 });
    expect(answer.total).toBe(0);
    expect(jobs).toEqual([]);
  });

  it('leaves the chat out when AGENT is switched off for Telegram', async () => {
    const { service, deliveries } = harness({ devices: 1, linked: true, telegramMode: 'OFF' });
    const answer = await service.send('owner', 'session', message);
    expect(answer.channels).toEqual({ PUSH: 1, TELEGRAM: 0 });
    expect(deliveries).toEqual([]);
  });

  it('counts no chat on a deployment without a bot', async () => {
    const { service, deliveries } = harness({ devices: 0, linked: true, bot: false });
    const answer = await service.send('owner', 'session', message);
    expect(answer.channels.TELEGRAM).toBe(0);
    expect(deliveries).toEqual([]);
  });

  it('refuses a message over the limit and sends nothing', async () => {
    const { service, jobs, receipts } = harness({
      devices: 1,
      linked: true,
      sentByCredential: SELF_NOTICE_LIMITS.perCredentialPerHour,
    });
    await expect(service.send('owner', 'token:t1', message)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(jobs).toEqual([]);
    expect(receipts).toEqual([]);
  });

  it('holds several tokens of one person to the person’s own limit', async () => {
    const { service } = harness({
      devices: 1,
      linked: false,
      sentByCredential: 0,
      sentByPerson: SELF_NOTICE_LIMITS.perPersonPerHour,
    });
    await expect(service.send('owner', 'token:t2', message)).rejects.toBeInstanceOf(AppError);
  });

  it('refuses a link that leaves this installation, before counting it', async () => {
    const { service, receipts } = harness({ devices: 1, linked: true });
    await expect(
      service.send('owner', 'token:t1', { ...message, url: 'https://elsewhere.example/x' }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(receipts).toEqual([]);
  });

  it('cuts a long text for the push and keeps it whole for Telegram', async () => {
    const body = 'ä'.repeat(1500);
    const { service, jobs, deliveries } = harness({ devices: 1, linked: true });
    await service.send('owner', 'token:t1', { title: 'Lang', body });
    const push = jobs.find((job) => job.queue === 'push')?.payload as {
      notification: { body: string };
    };
    expect(push.notification.body).toHaveLength(500);
    expect(push.notification.body.endsWith('…')).toBe(true);
    expect(JSON.parse(String(deliveries[0]?.text)).body).toBe(body);
  });
});

describe('the request names no recipient', () => {
  it('drops anything that would address somebody else', () => {
    const parsed = selfNoticeRequestSchema.parse({
      ...message,
      recipientId: 'someone-else',
      userId: 'someone-else',
      chatId: '12345',
      externalChatId: '12345',
    });
    expect(Object.keys(parsed).sort()).toEqual(['body', 'title']);
  });

  it('holds the title and the text to their lengths', () => {
    expect(selfNoticeRequestSchema.safeParse({ title: 'a'.repeat(121), body: 'x' }).success).toBe(
      false,
    );
    expect(selfNoticeRequestSchema.safeParse({ title: 'a', body: 'x'.repeat(2001) }).success).toBe(
      false,
    );
    expect(selfNoticeRequestSchema.safeParse({ title: 'a', body: '   ' }).success).toBe(false);
  });
});

describe('self notice limits', () => {
  it('names the limit a message would cross', () => {
    expect(selfNoticeLimitExceeded({ credential: 0, person: 0 })).toBeNull();
    expect(
      selfNoticeLimitExceeded({ credential: SELF_NOTICE_LIMITS.perCredentialPerHour, person: 0 }),
    ).toBe('perCredentialPerHour');
    expect(
      selfNoticeLimitExceeded({ credential: 0, person: SELF_NOTICE_LIMITS.perPersonPerHour }),
    ).toBe('perPersonPerHour');
  });

  it('cuts at a character, never inside one', () => {
    expect(cutForPush('kurz')).toBe('kurz');
    expect(cutForPush('😀'.repeat(10), 9)).toBe('😀😀😀😀…');
    expect(cutForPush('😀'.repeat(10), 9)).toHaveLength(9);
  });
});

describe('selfNoticeCredential', () => {
  const request = (fields: Partial<AuthenticatedRequest>) => fields as AuthenticatedRequest;

  it('counts a token, a run, an OAuth client and the browser apart', () => {
    expect(
      selfNoticeCredential(
        request({ exocortexCredential: 'api_token', exocortexApiTokenId: 't1' }),
        'u1',
      ),
    ).toBe('token:t1');
    expect(
      selfNoticeCredential(
        request({ exocortexCredential: 'service_token', exocortexAiRunId: 'r1' }),
        'u1',
      ),
    ).toBe('run:r1');
    expect(selfNoticeCredential(request({ exocortexCredential: 'service_token' }), 'u1')).toBe(
      'service:u1',
    );
    expect(selfNoticeCredential(request({ exocortexCredential: 'session' }), 'u1')).toBe('session');
  });
});

describe('what became of a message (GET /api/me/notify/:id)', () => {
  const at = new Date('2026-12-18T20:00:00Z');

  function statusHarness() {
    const asked: unknown[] = [];
    const prisma = {
      selfNotice: {
        findFirst: async (args: { where: { id: string; userId: string } }) => {
          asked.push(args.where);
          if (args.where.id !== 'notice-1' || args.where.userId !== 'owner') return null;
          return {
            id: 'notice-1',
            sentAt: at,
            targets: [
              {
                channel: 'PUSH',
                deviceId: 'device-1',
                status: 'FAILED',
                reason: 'push_failed',
                updatedAt: at,
                channelDelivery: null,
              },
              {
                channel: 'TELEGRAM',
                deviceId: null,
                status: 'PENDING',
                reason: null,
                updatedAt: at,
                channelDelivery: { status: 'SENT', lastError: null, sentAt: at },
              },
            ],
          };
        },
      },
    } as unknown as PrismaClient;
    const service = new SelfNoticeService(
      prisma,
      {} as QueueRegistry,
      { APP_URL: 'https://exo.example' } as unknown as ApiEnv,
    );
    return { service, asked };
  }

  it('answers its sender per target and as a whole', async () => {
    const { service, asked } = statusHarness();
    const answer = await service.status('owner', 'notice-1');
    expect(asked).toEqual([{ id: 'notice-1', userId: 'owner' }]);
    expect(answer).toEqual({
      id: 'notice-1',
      sentAt: at.toISOString(),
      status: 'sent',
      settled: true,
      error: null,
      counts: { pending: 0, sent: 1, failed: 1, dropped: 0 },
      targets: [
        {
          channel: 'PUSH',
          deviceId: 'device-1',
          status: 'failed',
          error: 'push_failed',
          updatedAt: at.toISOString(),
        },
        {
          channel: 'TELEGRAM',
          deviceId: null,
          status: 'sent',
          error: null,
          updatedAt: at.toISOString(),
        },
      ],
    });
  });

  it('answers another account exactly as a message that does not exist', async () => {
    const { service } = statusHarness();
    const foreign = await service.status('somebody-else', 'notice-1').catch((error) => error);
    const missing = await service.status('owner', 'notice-404').catch((error) => error);
    expect(foreign).toBeInstanceOf(AppError);
    expect(foreign).toMatchObject({ code: 'not_found' });
    expect(missing).toMatchObject({ code: 'not_found', message: foreign.message });
  });

  it('reads a chat target from its delivery, and passes reasons on only as codes', () => {
    const base = { deviceId: null, status: 'PENDING' as const, reason: null, updatedAt: at };
    expect(
      selfNoticeTargetOf({
        ...base,
        channel: 'TELEGRAM',
        channelDelivery: { status: 'PENDING', lastError: 'telegram_429', sentAt: null },
      }),
    ).toMatchObject({ status: 'pending', error: 'telegram_429' });
    expect(
      selfNoticeTargetOf({
        ...base,
        channel: 'TELEGRAM',
        channelDelivery: { status: 'DROPPED', lastError: 'not_linked', sentAt: null },
      }),
    ).toMatchObject({ status: 'dropped', error: 'not_linked' });
    expect(
      selfNoticeTargetOf({ ...base, channel: 'TELEGRAM', channelDelivery: null }),
    ).toMatchObject({ status: 'dropped', error: 'delivery_gone' });
    expect(
      selfNoticeTargetOf({
        ...base,
        channel: 'PUSH',
        deviceId: 'device-1',
        status: 'FAILED',
        reason: 'Push service answered 500: something a stranger wrote',
        channelDelivery: null,
      }),
    ).toMatchObject({ status: 'failed', error: 'error' });
  });
});
