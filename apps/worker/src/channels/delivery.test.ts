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
  subjectId: string | null;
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
    subjectId: null,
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
  binding?: { externalChatId: string; disabled?: boolean; role?: string } | null;
  run?: { createdById: string; status: string; resultText: string | null } | null;
  openAttention?: number;
  attention?: Record<string, unknown> | null;
  member?: boolean;
  answers: TelegramSendResult[];
}) {
  const row = { ...input.row };
  const sent: { chatId: string; text: string; html?: boolean }[] = [];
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
              user: {
                disabledAt: input.binding.disabled === true ? new Date() : null,
                role: input.binding.role ?? 'USER',
              },
            },
      ),
    },
    aiRun: {
      findUnique: vi.fn(async () =>
        input.run === null || input.run === undefined
          ? null
          : {
              ...input.run,
              conversationId: 'conv_0000001',
              conversation: { title: 'Wochenplan', document: null },
            },
      ),
    },
    attentionItem: {
      count: vi.fn(async () => input.openAttention ?? 0),
      findUnique: vi.fn(async () => input.attention ?? null),
    },
    workspaceMember: {
      findFirst: vi.fn(async () => (input.member === false ? null : { userId: 'user_0000001' })),
    },
    user: { findUnique: vi.fn(async () => ({ locale: 'de' })) },
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async () => 'job');
  const answers = [...input.answers];
  const telegram: TelegramClient = {
    sendMessage: vi.fn(async (message: { chatId: string; text: string; html?: boolean }) => {
      const answer = answers.shift() ?? { ok: true };
      if (answer.ok) sent.push(message);
      return answer;
    }),
    sendChatAction: vi.fn(async () => ({ ok: true }) as const),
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
    expect(test.sent).toEqual([{ chatId: '777', text: 'Hallo', html: false }]);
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

  it('sends a run answer as Telegram HTML built from its Markdown', async () => {
    const test = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: '**Ja** & <nein>' },
      answers: [],
    });
    await test.run();
    expect(test.sent).toEqual([
      { chatId: '777', text: '<b>Ja</b> &amp; &lt;nein&gt;', html: true },
    ]);
  });

  it('resends a part Telegram cannot read once, as plain text', async () => {
    const test = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: '**Ja** & mehr' },
      answers: [{ ok: false, retry: false, reason: 'telegram_parse' }],
    });
    await test.run();
    expect(test.sent).toEqual([{ chatId: '777', text: 'Ja & mehr', html: false }]);
    expect(test.row.status).toBe('SENT');
  });

  it('announces a finished chat by its name and a link, never its answer', async () => {
    const test = setup({
      row: delivery({ kind: 'notice_run', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'geheime Antwort' },
      answers: [],
    });
    await test.run();
    expect(test.sent[0]?.text).toContain('Wochenplan');
    expect(test.sent[0]?.text).toContain('https://example.test/chats?fortsetzen=conv_0000001');
    expect(test.sent[0]?.text).not.toContain('geheime Antwort');
  });

  it('announces a question only while it is open, addressed and readable', async () => {
    const item = {
      status: 'OPEN',
      recipientId: 'user_0000001',
      workspaceId: 'ws_00000001',
      title: 'Welche Variante?',
      action: null,
      kind: 'DECISION',
      aiRun: null,
    };
    const open = setup({
      row: delivery({ kind: 'notice_attention', subjectId: 'att_0000001', text: null }),
      binding: { externalChatId: '777' },
      attention: item,
      answers: [],
    });
    await open.run();
    expect(open.sent[0]?.text).toContain('Welche Variante?');
    expect(open.sent[0]?.text).toContain('https://example.test/wartet');

    const settled = setup({
      row: delivery({ kind: 'notice_attention', subjectId: 'att_0000001', text: null }),
      binding: { externalChatId: '777' },
      attention: { ...item, status: 'RESOLVED' },
      answers: [],
    });
    await settled.run();
    expect(settled.sent).toEqual([]);
    expect(settled.row).toMatchObject({ status: 'DROPPED', lastError: 'subject_settled' });

    const left = setup({
      row: delivery({ kind: 'notice_attention', subjectId: 'att_0000001', text: null }),
      binding: { externalChatId: '777' },
      attention: item,
      member: false,
      answers: [],
    });
    await left.run();
    expect(left.row).toMatchObject({ status: 'DROPPED', lastError: 'not_a_member' });
  });

  it('drops a reminder that waited too long, and an admin alert for somebody no longer admin', async () => {
    const late = setup({
      row: delivery({ kind: 'notice', text: '<b>Termin</b>', createdAt: new Date(0) }),
      binding: { externalChatId: '777' },
      answers: [],
    });
    await late.run();
    expect(late.row).toMatchObject({ status: 'DROPPED', lastError: 'stale' });

    const demoted = setup({
      row: delivery({ kind: 'notice_admin', text: '<b>CI rot</b>' }),
      binding: { externalChatId: '777', role: 'USER' },
      answers: [],
    });
    await demoted.run();
    expect(demoted.row).toMatchObject({ status: 'DROPPED', lastError: 'not_admin' });

    const admin = setup({
      row: delivery({ kind: 'notice_admin', text: '<b>CI rot</b>' }),
      binding: { externalChatId: '777', role: 'ADMIN' },
      answers: [],
    });
    await admin.run();
    expect(admin.sent).toEqual([{ chatId: '777', text: '<b>CI rot</b>', html: true }]);
  });

  it('sends a message to oneself as escaped text, never as the markup it contains', async () => {
    const words = {
      title: 'CI <rot> & *fett*',
      body: '<a href="https://evil.example">klick</a>\n**nicht fett** `kein code`',
      url: 'https://example.test/admin',
    };
    const test = setup({
      row: delivery({ kind: 'notice_self', text: JSON.stringify(words) }),
      binding: { externalChatId: '777' },
      answers: [],
    });
    await test.run();
    expect(test.sent).toHaveLength(1);
    const sent = test.sent[0]!;
    expect(sent).toMatchObject({ chatId: '777', html: true });
    expect(sent.text.startsWith('<b>CI &lt;rot&gt; &amp; *fett*</b>\n')).toBe(true);
    expect(sent.text).toContain('&lt;a href="https://evil.example"&gt;klick&lt;/a&gt;');
    expect(sent.text).toContain('**nicht fett** `kein code`');
    expect(sent.text).not.toContain('<a ');
    expect(sent.text).toContain('https://example.test/admin');
    // The words are not kept once they are out.
    expect(test.row).toMatchObject({ status: 'SENT', text: null });
  });

  it('drops a message to oneself without a person, unreadable, or a day late', async () => {
    const late = setup({
      row: delivery({
        kind: 'notice_self',
        text: JSON.stringify({ title: 'a', body: 'b', url: null }),
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      }),
      binding: { externalChatId: '777' },
      answers: [],
    });
    await late.run();
    expect(late.row).toMatchObject({ status: 'DROPPED', lastError: 'stale' });

    const broken = setup({
      row: delivery({ kind: 'notice_self', text: 'not json' }),
      binding: { externalChatId: '777' },
      answers: [],
    });
    await broken.run();
    expect(broken.row).toMatchObject({ status: 'DROPPED', lastError: 'unreadable' });

    const unlinked = setup({
      row: delivery({ kind: 'notice_self', text: JSON.stringify({ title: 'a', body: 'b' }) }),
      binding: null,
      answers: [],
    });
    await unlinked.run();
    expect(unlinked.row).toMatchObject({ status: 'DROPPED', lastError: 'not_linked' });
    expect(unlinked.sent).toEqual([]);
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
