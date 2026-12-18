import { describe, expect, it, vi } from 'vitest';

import { type ApiEnv } from '@exocortex/config';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';

import { TelegramWebhookService } from './telegram-webhook.service';

const SECRET = 's'.repeat(48);

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

function setup(options: { secret?: string; recent?: number; duplicate?: boolean } = {}) {
  const create = vi.fn(async (input: { data: Record<string, unknown> }) => {
    if (options.duplicate === true) {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      });
    }
    return { id: 'row_00000001', ...input.data };
  });
  const prisma = {
    channelInboundUpdate: {
      count: vi.fn(async () => options.recent ?? 0),
      create,
    },
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async () => 'job');
  const queues = { enqueue } as unknown as QueueRegistry;
  const env = {
    TELEGRAM_WEBHOOK_SECRET: 'secret' in options ? options.secret : SECRET,
  } as unknown as ApiEnv;
  return { service: new TelegramWebhookService(prisma, queues, env, logger), create, enqueue };
}

const body = {
  update_id: 99,
  message: {
    message_id: 1,
    from: { id: 5, is_bot: false },
    chat: { id: 5, type: 'private' },
    text: 'Hallo',
  },
};

describe('TelegramWebhookService', () => {
  it('is not there at all while the channel is off', async () => {
    const { service } = setup({ secret: undefined });
    await expect(
      service.receive({ secretHeader: SECRET, body, correlationId: 'c' }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses a call without the right secret, before reading anything', async () => {
    const { service, create } = setup();
    const call = service.receive({ secretHeader: 'wrong', body, correlationId: 'c' });
    await expect(call).rejects.toBeInstanceOf(AppError);
    await expect(call).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(create).not.toHaveBeenCalled();
  });

  it('stores a message under its update id and queues it', async () => {
    const { service, create, enqueue } = setup();
    expect(await service.receive({ secretHeader: SECRET, body, correlationId: 'c' })).toBe(
      'queued',
    );
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      updateId: 99n,
      externalChatId: '5',
      kind: 'text',
      text: 'Hallo',
      status: 'PENDING',
    });
    expect(enqueue).toHaveBeenCalledWith('channel-inbound', {
      correlationId: 'c',
      kind: 'update',
      updateRowId: 'row_00000001',
    });
  });

  it('turns a redelivered update into nothing', async () => {
    const { service, enqueue } = setup({ duplicate: true });
    expect(await service.receive({ secretHeader: SECRET, body, correlationId: 'c' })).toBe(
      'duplicate',
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('keeps a message over the per-chat limit as a record, unread and unqueued', async () => {
    const { service, create, enqueue } = setup({ recent: 20 });
    expect(await service.receive({ secretHeader: SECRET, body, correlationId: 'c' })).toBe(
      'rate_limited',
    );
    expect(create.mock.calls[0]?.[0].data).toMatchObject({ status: 'IGNORED', text: null });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('acknowledges and drops what is not a message', async () => {
    const { service, create } = setup();
    expect(
      await service.receive({
        secretHeader: SECRET,
        body: { update_id: 3, edited_message: {} },
        correlationId: 'c',
      }),
    ).toBe('dropped');
    expect(create).not.toHaveBeenCalled();
  });
});
