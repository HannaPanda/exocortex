import { describe, expect, it, vi } from 'vitest';

import { hashChannelApprovalToken, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { backoffMs, createChannelDeliveryProcessor, MAX_ATTEMPTS } from './delivery';
import {
  type TelegramClient,
  type TelegramInlineKeyboard,
  type TelegramSendResult,
} from './telegram-api';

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

interface PictureRow {
  id: string;
  generatedByRunId: string | null;
  conversationId: string | null;
  createdById: string;
  deletedAt: Date | null;
  mimeType: string;
  storageKey: string;
  byteSize: number;
  filename: string;
}

function picture(overrides: Partial<PictureRow>): PictureRow {
  return {
    id: 'att_0000001',
    generatedByRunId: 'run_0000001',
    conversationId: 'conv_0000001',
    createdById: 'user_0000001',
    deletedAt: null,
    mimeType: 'image/png',
    storageKey: 'ws/att_0000001',
    byteSize: 2048,
    filename: 'ki-bild.png',
    ...overrides,
  };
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
  binding?: {
    externalChatId: string;
    disabled?: boolean;
    role?: string;
    approvalButtons?: boolean;
  } | null;
  run?: { createdById: string; status: string; resultText: string | null } | null;
  /** The pause that made the run's message start a new conversation (issue #426). */
  startedAfterPauseMinutes?: number | null;
  openAttention?: number;
  attention?: Record<string, unknown> | null;
  member?: boolean;
  /** Attachments the stand-in holds, for a run's drawn pictures. */
  pictures?: PictureRow[];
  pictureGoneAtSend?: boolean;
  answers: TelegramSendResult[];
  fileAnswers?: TelegramSendResult[];
}) {
  const row = { ...input.row };
  const sent: {
    chatId: string;
    text: string;
    html?: boolean;
    keyboard?: TelegramInlineKeyboard;
  }[] = [];
  const buttons: Record<string, unknown>[] = [];
  const files: { chatId: string; as: string; filename: string; bytes: number }[] = [];
  const pictures = input.pictures ?? [];
  const pictureMatches = (picture: PictureRow, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, condition]) => {
      const value = (picture as unknown as Record<string, unknown>)[key];
      if (condition !== null && typeof condition === 'object') {
        const c = condition as { in?: unknown[]; not?: unknown };
        if (c.in !== undefined) return c.in.includes(value);
        if ('not' in c) return value !== c.not;
      }
      return value === condition;
    });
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
              id: 'bind_0000001',
              externalChatId: input.binding.externalChatId,
              approvalButtons: input.binding.approvalButtons ?? false,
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
    channelInboundUpdate: {
      findFirst: vi.fn(async () =>
        input.startedAfterPauseMinutes === undefined || input.startedAfterPauseMinutes === null
          ? null
          : { startedAfterPauseMinutes: input.startedAfterPauseMinutes },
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
    channelApprovalButton: {
      deleteMany: vi.fn(async ({ where }: { where: { deliveryId: string } }) => {
        const before = buttons.length;
        for (let index = buttons.length - 1; index >= 0; index -= 1) {
          if (buttons[index]?.['deliveryId'] === where.deliveryId) buttons.splice(index, 1);
        }
        return { count: before - buttons.length };
      }),
      createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
        buttons.push(...data);
        return { count: data.length };
      }),
    },
    attachment: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        pictures.filter((picture) => pictureMatches(picture, where)),
      ),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        input.pictureGoneAtSend === true
          ? null
          : (pictures.find((picture) => pictureMatches(picture, where)) ?? null),
      ),
    },
  } as unknown as PrismaClient;
  (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
    async (work: (tx: PrismaClient) => Promise<unknown>) => work(prisma),
  );
  const enqueue = vi.fn(async () => 'job');
  const answers = [...input.answers];
  const fileAnswers = [...(input.fileAnswers ?? [])];
  const telegram: TelegramClient = {
    sendMessage: vi.fn(
      async (message: {
        chatId: string;
        text: string;
        html?: boolean;
        keyboard?: TelegramInlineKeyboard;
      }) => {
        const answer = answers.shift() ?? { ok: true };
        if (answer.ok) sent.push(message);
        return answer;
      },
    ),
    answerCallbackQuery: vi.fn(async () => ({ ok: true }) as const),
    editMessageText: vi.fn(async () => ({ ok: true }) as const),
    removeKeyboard: vi.fn(async () => ({ ok: true }) as const),
    sendChatAction: vi.fn(async () => ({ ok: true }) as const),
    sendFile: vi.fn(
      async (file: { chatId: string; as: string; filename: string; bytes: Uint8Array }) => {
        const answer = fileAnswers.shift() ?? { ok: true };
        if (answer.ok) {
          files.push({
            chatId: file.chatId,
            as: file.as,
            filename: file.filename,
            bytes: file.bytes.byteLength,
          });
        }
        return answer;
      },
    ),
    downloadFile: vi.fn(),
  };
  const storage = {
    readObjectHead: vi.fn(async ({ byteCount }: { byteCount: number }) => Buffer.alloc(byteCount)),
  } as unknown as ObjectStorage;
  const process = createChannelDeliveryProcessor({
    prisma,
    queues: { enqueue } as unknown as QueueRegistry,
    telegram,
    appUrl: 'https://example.test',
    logger,
    storage,
  });
  return {
    row,
    sent,
    files,
    buttons,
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

  it('says in one line above the answer that a pause started a new conversation (issue #426)', async () => {
    const hours = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Die Antwort' },
      startedAfterPauseMinutes: 120,
      answers: [],
    });
    await hours.run();
    expect(hours.sent[0]?.text).toBe(
      '<i>Neue Unterhaltung, weil du 2 Stunden lang nichts geschrieben hast. Die vorige findest du im Browser unter Chats.</i>\n\nDie Antwort',
    );

    const minutes = setup({
      row: delivery({ kind: 'run_failed', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'FAILED', resultText: null },
      startedAfterPauseMinutes: 90,
      answers: [],
    });
    await minutes.run();
    expect(minutes.sent[0]?.text).toMatch(/^<i>Neue Unterhaltung, weil du 90 Minuten lang/);

    const continued = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Weiter' },
      answers: [],
    });
    await continued.run();
    expect(continued.sent[0]?.text).toBe('Weiter');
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

  it('sends the pictures a run drew into its chat after its words, to the linked chat', async () => {
    const test = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Hier ist es.' },
      pictures: [
        picture({ id: 'att_0000001' }),
        picture({ id: 'att_0000002', mimeType: 'image/webp', filename: 'ki-bild.webp' }),
        // Not this run's, not this chat's, not this person's, or deleted: never sent.
        picture({ id: 'att_0000003', generatedByRunId: 'run_other' }),
        picture({ id: 'att_0000004', conversationId: 'conv_other' }),
        picture({ id: 'att_0000005', createdById: 'someone_else' }),
        picture({ id: 'att_0000006', deletedAt: new Date() }),
        // A file the person sent in that chat is not a drawn picture.
        picture({ id: 'att_0000007', generatedByRunId: null }),
      ],
      answers: [],
    });
    await test.run();
    expect(test.sent.map((message) => message.text)).toEqual(['Hier ist es.']);
    expect(test.files).toEqual([
      { chatId: '777', as: 'photo', filename: 'ki-bild.png', bytes: 2048 },
      // Telegram shows a JPEG or PNG as a photo; anything else goes as a file.
      { chatId: '777', as: 'document', filename: 'ki-bild.webp', bytes: 2048 },
    ]);
    expect(test.row).toMatchObject({ status: 'SENT', partsSent: 3 });
  });

  it('continues after the words when only a picture has to wait, and skips one Telegram refuses', async () => {
    const test = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Bilder:' },
      pictures: [picture({ id: 'att_0000001' }), picture({ id: 'att_0000002' })],
      answers: [],
      fileAnswers: [{ ok: false, retry: true, retryAfterMs: 3000, reason: 'telegram_429' }],
    });
    await test.run();
    expect(test.row).toMatchObject({ status: 'PENDING', partsSent: 1, attempts: 1 });
    expect(test.enqueue).toHaveBeenCalledWith(
      'channel-delivery',
      { correlationId: 'c', deliveryId: test.row.id },
      { delay: 3000 },
    );

    // The next try sends no word twice; a picture Telegram refuses is left
    // to the browser and the rest goes on.
    const again = setup({
      row: delivery({ ...test.row }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Bilder:' },
      pictures: [picture({ id: 'att_0000001' }), picture({ id: 'att_0000002' })],
      answers: [],
      fileAnswers: [{ ok: false, retry: false, reason: 'telegram_400' }],
    });
    await again.run();
    expect(again.sent).toEqual([]);
    expect(again.files).toHaveLength(1);
    expect(again.row).toMatchObject({ status: 'SENT', partsSent: 3 });
  });

  it('drops a picture that is gone by the time it is sent', async () => {
    const test = setup({
      row: delivery({ kind: 'run_answer', runId: 'run_0000001', text: null, partsSent: 1 }),
      binding: { externalChatId: '777' },
      run: { createdById: 'user_0000001', status: 'COMPLETED', resultText: 'Bild:' },
      pictures: [picture({ id: 'att_0000001' })],
      // Listed when the parts were built, deleted before its turn came.
      pictureGoneAtSend: true,
      answers: [],
    });
    await test.run();
    expect(test.files).toEqual([]);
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

  it('puts buttons under an approval only where the person switched them on (ADR-137)', async () => {
    const approval = {
      status: 'OPEN',
      recipientId: 'user_0000001',
      workspaceId: 'ws_00000001',
      title: 'Seite veröffentlichen?',
      action: 'Seite veröffentlichen',
      kind: 'APPROVAL',
      subject: null,
      options: [
        { id: 'yes', label: 'Ja' },
        { id: 'no', label: 'Nein' },
      ],
      noteMode: 'OPTIONAL',
      workflowExecutionId: null,
      aiRun: null,
    };
    const row = (): DeliveryRow =>
      delivery({ kind: 'notice_attention', subjectId: 'att_0000001', text: null });

    const on = setup({
      row: row(),
      binding: { externalChatId: '777', approvalButtons: true },
      attention: approval,
      answers: [],
    });
    await on.run();
    const keyboard = on.sent[0]?.keyboard ?? [];
    const keys = keyboard.flat();
    expect(keys.map((key) => key.text)).toEqual(['Ja', 'Nein']);
    for (const key of keys) {
      expect(key.callbackData).toMatch(/^a1:[A-Za-z0-9_-]{43}$/);
      expect(Buffer.byteLength(key.callbackData)).toBeLessThanOrEqual(64);
    }
    // Only the hash is stored, bound to the item, the option, the person and the link.
    expect(on.buttons).toEqual(
      keys.map((key, index) =>
        expect.objectContaining({
          tokenHash: hashChannelApprovalToken(key.callbackData),
          attentionItemId: 'att_0000001',
          optionId: index === 0 ? 'yes' : 'no',
          userId: 'user_0000001',
          bindingId: 'bind_0000001',
          deliveryId: 'del_00000001',
        }),
      ),
    );
    expect(JSON.stringify(on.buttons)).not.toContain(keys[0]!.callbackData);

    // A workflow's approval: the reader's own words for its catalogued options.
    const workflow = setup({
      row: row(),
      binding: { externalChatId: '777', approvalButtons: true },
      attention: {
        ...approval,
        options: [
          { id: 'approve', label: null },
          { id: 'reject', label: null },
        ],
        workflowExecutionId: 'exec_0000001',
      },
      answers: [],
    });
    await workflow.run();
    expect((workflow.sent[0]?.keyboard ?? []).flat().map((key) => key.text)).toEqual([
      'Freigeben',
      'Ablehnen',
    ]);

    const cases: [string, Record<string, unknown>, boolean][] = [
      ['switched off', approval, false],
      [
        'a changeset',
        { ...approval, subject: { kind: 'changeset', changesetId: 'c', hash: 'h' } },
        true,
      ],
      ['words required', { ...approval, noteMode: 'REQUIRED' }, true],
      ['no options', { ...approval, options: [] }, true],
      ['a question', { ...approval, kind: 'DECISION', action: null }, true],
    ];
    for (const [label, attention, switchedOn] of cases) {
      const test = setup({
        row: row(),
        binding: { externalChatId: '777', approvalButtons: switchedOn },
        attention,
        answers: [],
      });
      await test.run();
      expect(test.sent[0]?.keyboard, label).toBeUndefined();
      expect(test.buttons, label).toEqual([]);
      expect(test.sent[0]?.text, label).toContain('https://example.test/wartet');
    }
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
