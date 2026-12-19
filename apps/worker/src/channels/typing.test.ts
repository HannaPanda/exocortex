import { describe, expect, it, vi } from 'vitest';

import { type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { type TelegramClient, type TelegramSendResult } from './telegram-api';
import { TYPING_INTERVAL_MS, TYPING_MAX_MS, typingBeat, typingFailures } from './typing';

const NOW = new Date('2026-12-18T12:00:00Z');

function setup(input: {
  run?: { status: string; createdAt: Date; createdById: string } | null;
  claimed?: number;
  disabled?: boolean;
  action?: TelegramSendResult;
  telegram?: boolean;
}) {
  const updateMany = vi.fn(async (_query: unknown) => ({ count: input.claimed ?? 1 }));
  const prisma = {
    channelBinding: {
      findUnique: vi.fn(async () => ({
        userId: 'user_0000001',
        externalChatId: '777',
        typingRunId: 'run_0000001',
        user: { disabledAt: input.disabled === true ? NOW : null },
      })),
      updateMany,
    },
    aiRun: {
      findUnique: vi.fn(async () =>
        input.run === undefined
          ? {
              status: 'RUNNING',
              createdAt: new Date(NOW.getTime() - 10_000),
              createdById: 'user_0000001',
            }
          : input.run,
      ),
    },
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async () => 'job');
  const sendChatAction = vi.fn(async () => input.action ?? ({ ok: true } as const));
  const telegram: TelegramClient = {
    sendMessage: vi.fn(),
    sendChatAction,
    answerCallbackQuery: vi.fn(),
    editMessageText: vi.fn(),
    removeKeyboard: vi.fn(),
    sendFile: vi.fn(),
    downloadFile: vi.fn(),
  };
  const beat = () =>
    typingBeat(
      {
        prisma,
        queues: { enqueue } as unknown as QueueRegistry,
        telegram: input.telegram === false ? null : telegram,
        logger: { debug: vi.fn() },
      },
      { bindingId: 'bind_000001', runId: 'run_0000001', correlationId: 'c', now: NOW },
    );
  return { beat, enqueue, sendChatAction, updateMany };
}

describe('the typing indicator', () => {
  it('sends the action and queues the next beat while the run works', async () => {
    const test = setup({});
    expect(await test.beat()).toBe('sent');
    expect(test.sendChatAction).toHaveBeenCalledWith({ chatId: '777', action: 'typing' });
    expect(test.enqueue).toHaveBeenCalledWith(
      'channel-inbound',
      { correlationId: 'c', kind: 'typing', bindingId: 'bind_000001', runId: 'run_0000001' },
      { delay: TYPING_INTERVAL_MS },
    );
  });

  it('stops when the run is over, too old, somebody else’s, or the account is locked', async () => {
    for (const run of [
      { status: 'COMPLETED', createdAt: NOW, createdById: 'user_0000001' },
      {
        status: 'RUNNING',
        createdAt: new Date(NOW.getTime() - TYPING_MAX_MS - 1),
        createdById: 'user_0000001',
      },
      { status: 'RUNNING', createdAt: NOW, createdById: 'someone_else' },
      null,
    ]) {
      const test = setup({ run });
      expect(await test.beat()).toBe('stopped');
      expect(test.sendChatAction).not.toHaveBeenCalled();
      expect(test.enqueue).not.toHaveBeenCalled();
    }
    const locked = setup({ disabled: true });
    expect(await locked.beat()).toBe('stopped');
    expect(locked.enqueue).not.toHaveBeenCalled();
  });

  it('leaves the chat to the chain that claimed it, so two chains become one', async () => {
    const test = setup({ claimed: 0 });
    expect(await test.beat()).toBe('claimed_elsewhere');
    expect(test.sendChatAction).not.toHaveBeenCalled();
    expect(test.enqueue).not.toHaveBeenCalled();
  });

  it('counts a failed action, keeps going, and waits as long as Telegram asks', async () => {
    const before = typingFailures();
    const test = setup({
      action: { ok: false, retry: true, retryAfterMs: 12_000, reason: 'telegram_429' },
    });
    expect(await test.beat()).toBe('failed');
    expect(typingFailures()).toBe(before + 1);
    expect(test.enqueue).toHaveBeenCalledWith('channel-inbound', expect.anything(), {
      delay: 12_000,
    });
  });

  it('does nothing without a bot', async () => {
    const test = setup({ telegram: false });
    expect(await test.beat()).toBe('stopped');
  });
});
