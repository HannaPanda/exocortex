import { describe, expect, it, vi } from 'vitest';

import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { backoffMs, createChannelDeliveryProcessor, MAX_ATTEMPTS } from './delivery';
import { type TelegramClient, type TelegramSendResult } from './telegram-api';

interface DeliveryRow {
  id: string;
  channel: 'TELEGRAM';
  idempotencyKey: string;
  userId: string | null;
  externalChatId: string | null;
  kind: string;
  runId: string | null;
  text: string | null;
  status: string;
  attempts: number;
  partsSent: number;
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
}

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

function delivery(overrides: Partial<DeliveryRow>): DeliveryRow {
  return {
    id: 'del_00000001',
    channel: 'TELEGRAM',
    idempotencyKey: 'k',
    userId: 'user_0000001',
    externalChatId: null,
    kind: 'reply',
    runId: null,
    text: 'Hallo',
    status: 'PENDING',
    attempts: 0,
    partsSent: 0,
    lastError: null,
    createdAt: new Date(),
    sentAt: null,
    ...overrides,
  };
}

function setup(input: {
  row: DeliveryRow;
  binding?: { externalChatId: string; disabled?: boolean } | null;
  run?: { createdById: string; status: string; resultText: string | null } | null;
  openAttention?: number;
  answers: TelegramSendResult[];
}) {
  const row = { ...input.row };
  const sent: { chatId: string; text: string }[] = [];
  const prisma = {
    channelDelivery: {
      findUnique: vi.fn(async () => ({ ...row })),
      update: vi.fn(async ({ data }: { data: Partial<DeliveryRow> }) => {
        Object.assign(row, data);
        return row;
      }),
    },
    channelBinding: {
      findUnique: vi.fn(async () =>
        input.binding === null || input.binding === undefined
          ? null
          : {
              externalChatId: input.binding.externalChatId,
              user: { disabledAt: input.binding.disabled === true ? new Date() : null },
            },
      ),
    },
    aiRun: {
      findUnique: vi.fn(async () =>
        input.run === null || input.run === undefined
          ? null
          : { ...input.run, conversationId: 'conv_0000001' },
      ),
    },
    attentionItem: { count: vi.fn(async () => input.openAttention ?? 0) },
    user: { findUnique: vi.fn(async () => ({ locale: 'de' })) },
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async () => 'job');
  const answers = [...input.answers];
  const telegram: TelegramClient = {
    sendMessage: vi.fn(async (message: { chatId: string; text: string }) => {
      const answer = answers.shift() ?? { ok: true };
      if (answer.ok) sent.push(message);
      return answer;
    }),
  };
  const process = createChannelDeliveryProcessor({
    prisma,
    queues: { enqueue } as unknown as QueueRegistry,
    telegram,
    appUrl: 'https://example.test',
    logger,
  });
  return {
    row,
    sent,
    enqueue,
    run: () => process({ payload: { correlationId: 'c', deliveryId: row.id } }),
  };
}

describe('channel delivery', () => {
  it('sends to the chat of the link as it stands now', async () => {
    const test = setup({ row: delivery({}), binding: { externalChatId: '777' }, answers: [] });
    await test.run();
    expect(test.sent).toEqual([{ chatId: '777', text: 'Hallo' }]);
    expect(test.row.status).toBe('SENT');
    expect(test.row.text).toBeNull();
  });

  it('sends nothing once the link is gone, or the account is locked', async () => {
    const gone = setup({ row: delivery({}), binding: null, answers: [] });
    await gone.run();
    expect(gone.sent).toEqual([]);
    expect(gone.row).toMatchObject({ status: 'DROPPED', lastError: 'not_linked' });

    const locked = setup({
      row: delivery({}),
      binding: { externalChatId: '777', disabled: true },
      answers: [],
    });
    await locked.run();
    expect(locked.sent).toEqual([]);
    expect(locked.row.status).toBe('DROPPED');
  });

  it('does nothing for a delivery that is no longer pending', async () => {
    const test = setup({
      row: delivery({ status: 'SENT' }),
      binding: { externalChatId: '777' },
      answers: [],
    });
    await test.run();
    expect(test.sent).toEqual([]);
  });

  it('reads a run answer from the run, only when it is the person’s own', async () => {
    const own = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Die Antwort' },
      openAttention: 1,
      answers: [],
    });
    await own.run();
    expect(own.sent[0]?.text).toContain('Die Antwort');
    expect(own.sent[0]?.text).toContain('https://example.test/chats?fortsetzen=conv_0000001');

    const foreign = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'someone_else', status: 'COMPLETED', resultText: 'geheim' },
      answers: [],
    });
    await foreign.run();
    expect(foreign.sent).toEqual([]);
    expect(foreign.row.status).toBe('DROPPED');
  });

  it('waits as long as Telegram asks after a 429, then continues with the next part', async () => {
    const long = 'Satz. '.repeat(1500);
    const test = setup({
      row: delivery({ text: long }),
      binding: { externalChatId: '777' },
      answers: [
        { ok: true },
        { ok: false, retry: true, retryAfterMs: 9000, reason: 'telegram_429' },
      ],
    });
    await test.run();
    expect(test.row).toMatchObject({ status: 'PENDING', partsSent: 1, attempts: 1 });
    expect(test.enqueue).toHaveBeenCalledWith(
      'channel-delivery',
      { correlationId: 'c', deliveryId: test.row.id },
      { delay: 9000 },
    );
  });

  it('gives up after the last attempt, and at once on a refusal', async () => {
    const tired = setup({
      row: delivery({ attempts: MAX_ATTEMPTS - 1 }),
      binding: { externalChatId: '777' },
      answers: [{ ok: false, retry: true, retryAfterMs: null, reason: 'telegram_502' }],
    });
    await tired.run();
    expect(tired.row).toMatchObject({ status: 'FAILED', lastError: 'telegram_502' });
    expect(tired.enqueue).not.toHaveBeenCalled();

    const blocked = setup({
      row: delivery({}),
      binding: { externalChatId: '777' },
      answers: [{ ok: false, retry: false, reason: 'telegram_403' }],
    });
    await blocked.run();
    expect(blocked.row).toMatchObject({ status: 'FAILED', lastError: 'telegram_403' });
  });

  it('backs off by doubling, capped at five minutes', () => {
    expect(backoffMs(1)).toBe(2_000);
    expect(backoffMs(3)).toBe(8_000);
    expect(backoffMs(20)).toBe(300_000);
  });
});
