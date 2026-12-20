import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { ChannelLinksService } from './channel-links.service';

/**
 * The pause before a new Telegram conversation against the real database
 * (issue #426): two hours on a new link, changed only by the person and only
 * when named, recorded as a channel event, and refused from a run's token.
 */
loadDotEnv();

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

let prisma: PrismaClient;
let links: ChannelLinksService;
let userId: string;
const suffix = Date.now().toString(36);
const telegramId = String(800_000_000 + Math.floor(Math.random() * 99_999_999));

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const env = { TELEGRAM_WEBHOOK_SECRET: 's'.repeat(48) } as unknown as ApiEnv;
  // No workspace is named in these requests, so access is never asked.
  const access = {
    findRole: vi.fn(async () => {
      throw new Error('access was asked although no workspace was named');
    }),
  } as unknown as WorkspaceAccessService;
  links = new ChannelLinksService(prisma, env, logger, access);
  const user = await prisma.user.create({
    data: { email: `channel-pause-${suffix}@exocortex.test`, name: 'Pause', emailVerified: true },
  });
  userId = user.id;
  await prisma.channelBinding.create({
    data: {
      userId,
      channel: 'TELEGRAM',
      externalUserId: telegramId,
      externalChatId: telegramId,
      conversationId: null,
    },
  });
});

afterAll(async () => {
  await prisma.channelEvent.deleteMany({ where: { externalUserId: telegramId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('the pause before a new Telegram conversation (issue #426)', () => {
  const person = () => ({ userId, sessionId: `session_${suffix}` });

  it('is two hours on a new link and reads back on the status', async () => {
    const status = await links.status(userId);
    expect(status.link?.newConversationAfterMinutes).toBe(120);
  });

  it('changes only what the request names, and records the change', async () => {
    const status = await links.update(person(), { newConversationAfterMinutes: 45 });
    expect(status.link).toMatchObject({ newConversationAfterMinutes: 45, workspaceId: null });
    const events = await prisma.channelEvent.findMany({
      where: { userId, kind: 'new_conversation_after' },
    });
    expect(events.map((event) => event.detail)).toEqual(['45']);

    // The same value again changes nothing and records nothing.
    await links.update(person(), { newConversationAfterMinutes: 45 });
    expect(
      await prisma.channelEvent.count({ where: { userId, kind: 'new_conversation_after' } }),
    ).toBe(1);

    const off = await links.update(person(), { newConversationAfterMinutes: 0 });
    expect(off.link?.newConversationAfterMinutes).toBe(0);
    const stored = await prisma.channelBinding.findUniqueOrThrow({
      where: { userId_channel: { userId, channel: 'TELEGRAM' } },
    });
    expect(stored.newConversationAfterMinutes).toBe(0);
  });

  it('keeps the conversation the link continues when only the pause changes', async () => {
    await prisma.channelBinding.update({
      where: { userId_channel: { userId, channel: 'TELEGRAM' } },
      data: { conversationId: 'conversation_kept_0001' },
    });
    const status = await links.update(person(), { newConversationAfterMinutes: 240 });
    expect(status.link).toMatchObject({
      newConversationAfterMinutes: 240,
      conversationId: 'conversation_kept_0001',
    });
  });

  it('is refused from a run’s token before anything changes', async () => {
    await expect(
      links.update({ userId, sessionId: 'service:ai-tools' }, { newConversationAfterMinutes: 5 }),
    ).rejects.toMatchObject({ code: 'channel_from_run' });
    const stored = await prisma.channelBinding.findUniqueOrThrow({
      where: { userId_channel: { userId, channel: 'TELEGRAM' } },
    });
    expect(stored.newConversationAfterMinutes).toBe(240);
  });
});
