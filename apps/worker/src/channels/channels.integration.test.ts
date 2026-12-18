import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import {
  createPrismaClient,
  hashChannelPairingCode,
  Prisma,
  type PrismaClient,
} from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { createChannelInboundProcessor } from './inbound';

/**
 * The guarantees of the Telegram channel that live in the database (issue
 * #211, ADR-134): an update id is stored once, a pairing code links once, a
 * delivery names exactly one target, and an account's link goes with it.
 */
loadDotEnv();

const logger = createLogger({ name: 'channels-test', level: 'silent' });
let prisma: PrismaClient;
let userId: string;
let workspaceId: string;
const suffix = Date.now().toString(36);
const telegramId = String(900_000_000 + Math.floor(Math.random() * 99_999_999));
const baseUpdateId = BigInt(Date.now());

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const [user, workspace] = await Promise.all([
    prisma.user.create({
      data: { email: `channels-${suffix}@exocortex.test`, name: 'Kanal', emailVerified: true },
    }),
    prisma.workspace.create({ data: { name: `Kanal ${suffix}`, slug: `kanal-${suffix}` } }),
  ]);
  userId = user.id;
  workspaceId = workspace.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role: 'OWNER' } });
});

afterAll(async () => {
  await prisma.channelInboundUpdate.deleteMany({ where: { externalUserId: telegramId } });
  await prisma.channelDelivery.deleteMany({ where: { externalChatId: telegramId } });
  await prisma.channelEvent.deleteMany({ where: { externalUserId: telegramId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

function inbound(updateOffset: number, text: string) {
  return prisma.channelInboundUpdate.create({
    data: {
      channel: 'TELEGRAM',
      updateId: baseUpdateId + BigInt(updateOffset),
      externalChatId: telegramId,
      externalUserId: telegramId,
      chatType: 'private',
      kind: text.startsWith('/') ? 'command' : 'text',
      text,
    },
  });
}

describe('telegram channel in the database', () => {
  it('stores an update id once', async () => {
    await inbound(1, 'eins');
    await expect(inbound(1, 'eins noch mal')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002',
    );
  });

  it('links with a code once, and the second use of it links nothing', async () => {
    await prisma.channelPairingCode.create({
      data: {
        userId,
        channel: 'TELEGRAM',
        codeHash: hashChannelPairingCode('QRST6789'),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const enqueue = vi.fn(async () => 'job');
    const process = createChannelInboundProcessor({
      prisma,
      queues: { enqueue } as unknown as QueueRegistry,
      apiClientFor: null,
      appUrl: 'https://example.test',
      logger,
    });
    const first = await inbound(2, '/start qrst-6789');
    await process({ payload: { correlationId: 'c', kind: 'update', updateRowId: first.id } });
    const binding = await prisma.channelBinding.findUnique({
      where: { userId_channel: { userId, channel: 'TELEGRAM' } },
    });
    expect(binding).toMatchObject({ externalUserId: telegramId, externalChatId: telegramId });
    expect(await prisma.channelPairingCode.count({ where: { userId } })).toBe(0);
    expect(
      await prisma.channelEvent.count({
        where: { userId, kind: 'linked', externalUserId: telegramId },
      }),
    ).toBe(1);

    const again = await inbound(3, '/start QRST6789');
    await process({ payload: { correlationId: 'c', kind: 'update', updateRowId: again.id } });
    expect(await prisma.channelInboundUpdate.findUnique({ where: { id: again.id } })).toMatchObject(
      { status: 'IGNORED', outcome: 'already_linked', text: null },
    );
  });

  it('refuses a delivery with no target or two', async () => {
    await expect(
      prisma.channelDelivery.create({
        data: { channel: 'TELEGRAM', idempotencyKey: `none-${suffix}`, kind: 'reply' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.channelDelivery.create({
        data: {
          channel: 'TELEGRAM',
          idempotencyKey: `both-${suffix}`,
          kind: 'reply',
          userId,
          externalChatId: telegramId,
        },
      }),
    ).rejects.toThrow();
  });

  it('takes the link away with the account', async () => {
    const other = await prisma.user.create({
      data: { email: `channels-b-${suffix}@exocortex.test`, name: 'Kanal B', emailVerified: true },
    });
    await prisma.channelBinding.create({
      data: {
        userId: other.id,
        channel: 'TELEGRAM',
        externalUserId: `${telegramId}1`,
        externalChatId: `${telegramId}1`,
      },
    });
    await prisma.user.delete({ where: { id: other.id } });
    expect(await prisma.channelBinding.count({ where: { userId: other.id } })).toBe(0);
  });
});
