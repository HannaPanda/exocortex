import { describe, expect, it, vi } from 'vitest';

import { type TranscriptionGate } from '@exocortex/auth';
import { type ChannelApprovalAnswerResponse } from '@exocortex/contracts';
import { hashChannelPairingCode, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type QueueRegistry } from '@exocortex/queue';

import { createChannelInboundProcessor } from './inbound';
import { type ChannelVoice } from './inbound-voice';
import { type TelegramClient } from './telegram-api';

/**
 * The inbound half against an in-memory stand-in for the few tables it
 * touches. The stand-in reads only the filters the processor uses; the
 * database-level guarantees (the unique update id, the unique code hash)
 * are the integration test's and the webhook test's.
 */

interface Row {
  id: string;
  channel: 'TELEGRAM';
  updateId: bigint;
  externalChatId: string;
  externalUserId: string;
  externalMessageId: string | null;
  chatType: string;
  kind: string;
  text: string | null;
  status: string;
  outcome: string | null;
  userId: string | null;
  conversationId: string | null;
  runId: string | null;
  fileId: string | null;
  fileSize: number | null;
  fileName: string | null;
  fileDuration: number | null;
  mediaGroupId: string | null;
  attachmentId: string | null;
  callbackQueryId: string | null;
  callbackDataHash: string | null;
  startedAfterPauseMinutes: number | null;
  receivedAt: Date;
  processedAt: Date | null;
}

interface Binding {
  id: string;
  userId: string;
  channel: 'TELEGRAM';
  externalUserId: string;
  externalChatId: string;
  workspaceId: string | null;
  conversationId: string | null;
  createdAt: Date;
  lastInboundAt: Date | null;
  newConversationAfterMinutes: number;
}

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

type Where = Record<string, unknown>;

function matches(record: Record<string, unknown>, where: Where): boolean {
  for (const [key, condition] of Object.entries(where)) {
    const value = record[key];
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      const c = condition as Record<string, unknown>;
      if ('in' in c && !(c['in'] as unknown[]).includes(value)) return false;
      if ('not' in c && value === c['not']) return false;
      if ('gte' in c && !((value as Date) >= (c['gte'] as Date))) return false;
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

interface Upload {
  path: string;
  filename: string;
  contentType: string;
  bytes: number;
}

function world(
  options: {
    openRun?: boolean;
    conversationExists?: boolean;
    /** What Telegram hands over for a file id; absent ids are a download that failed. */
    files?: Record<string, Uint8Array>;
    /** API error codes for uploads, by file name. */
    uploadRefusals?: Record<string, { code: string; details?: unknown }>;
    /** Attachments still unsent in the conversation, by id. */
    unsentAttachments?: string[];
    /** Hearing voice messages (ADR-136); absent refuses them as switched off. */
    voice?: ChannelVoice;
    /** What the API answers about a pressed approval button (ADR-137); an Error fails the call. */
    approval?: ChannelApprovalAnswerResponse | Error;
    /** The answered item as the notice reads it, beyond its title and options (issue #441). */
    attention?: { subject?: unknown; resolution?: unknown; settledById?: string | null };
  } = {},
) {
  let clock = new Date();
  /** When the conversation the link continues last saw a message (issue #426). */
  let conversationLastMessageAt = clock;
  /** When the conversation's newest run ended without a message, if it did. */
  let lastRunFinishedAt: Date | null = null;
  const uploads: Upload[] = [];
  const downloads: string[] = [];
  const updates: Row[] = [];
  const bindings: Binding[] = [];
  const deliveries: {
    idempotencyKey: string;
    userId: string | null;
    externalChatId: string | null;
    text: string | null;
    createdAt: Date;
  }[] = [];
  const events: {
    kind: string;
    externalUserId: string | null;
    detail: string | null;
    count: number;
    createdAt: Date;
    id: string;
    channel: string;
    userId: string | null;
  }[] = [];
  const codes: {
    id: string;
    userId: string;
    channel: 'TELEGRAM';
    codeHash: string;
    expiresAt: Date;
  }[] = [];
  let openRun = options.openRun ?? false;
  let locked = false;
  const approvalCalls: { userId: string; path: string; timeoutMs?: number }[] = [];
  const approvalClientFor = (userId: string): ExocortexApiClient =>
    ({
      request: vi.fn(async ({ path, timeoutMs }: { path: string; timeoutMs?: number }) => {
        approvalCalls.push({ userId, path, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
        if (options.approval instanceof Error) throw options.approval;
        return options.approval ?? { outcome: 'invalid', attentionItemId: null, optionId: null };
      }),
    }) as unknown as ExocortexApiClient;
  const transcriptions: Record<string, unknown>[] = [];

  const prisma = {
    transcription: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `tr_${transcriptions.length + 1}`, ...data };
        transcriptions.push(row);
        return row;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = transcriptions.find((entry) => entry['id'] === where.id);
          if (row !== undefined) Object.assign(row, data);
          return row;
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = transcriptions.find((entry) => entry['id'] === where.id);
          if (row !== undefined) Object.assign(row, data);
          return { count: row === undefined ? 0 : 1 };
        },
      ),
    },
    channelInboundUpdate: {
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          updates.find((row) => row.id === where.id) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        updates.filter((row) => matches(row as unknown as Record<string, unknown>, where)),
      ),
      count: vi.fn(
        async ({ where }: { where: Where }) =>
          updates.filter((row) => matches(row as unknown as Record<string, unknown>, where)).length,
      ),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const hit = updates.filter((row) =>
          matches(row as unknown as Record<string, unknown>, where),
        );
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = updates.find((entry) => entry.id === where.id);
        if (row !== undefined) Object.assign(row, data);
        return row;
      }),
    },
    attachment: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        (options.unsentAttachments ?? []).includes(where.id) ? { id: where.id } : null,
      ),
    },
    channelDelivery: {
      createManyAndReturn: vi.fn(async ({ data }: { data: (typeof deliveries)[number][] }) => {
        const out = [];
        for (const entry of data) {
          if (deliveries.some((existing) => existing.idempotencyKey === entry.idempotencyKey))
            continue;
          deliveries.push({ ...entry, createdAt: new Date() });
          out.push({ id: `del_${deliveries.length}` });
        }
        return out;
      }),
      count: vi.fn(
        async ({ where }: { where: Where }) =>
          deliveries.filter((row) => matches(row as unknown as Record<string, unknown>, where))
            .length,
      ),
    },
    channelEvent: {
      findFirst: vi.fn(
        async ({ where }: { where: Where }) =>
          events.find((row) => matches(row as unknown as Record<string, unknown>, where)) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        events.filter((row) => matches(row as unknown as Record<string, unknown>, where)),
      ),
      update: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = events.find((event) => event.id === where.id);
        if (row !== undefined) row.count += 1;
        return row;
      }),
      create: vi.fn(async ({ data }: { data: Partial<(typeof events)[number]> }) => {
        events.push({
          id: `ev_${events.length}`,
          count: 1,
          externalUserId: null,
          detail: null,
          userId: null,
          channel: 'TELEGRAM',
          kind: '',
          createdAt: new Date(),
          ...data,
        });
      }),
    },
    channelPairingCode: {
      findUnique: vi.fn(
        async ({ where }: { where: { codeHash: string } }) =>
          codes.find((code) => code.codeHash === where.codeHash) ?? null,
      ),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        const index = codes.findIndex((code) => code.id === where.id);
        if (index === -1) return { count: 0 };
        codes.splice(index, 1);
        return { count: 1 };
      }),
    },
    channelBinding: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: {
            id?: string;
            channel_externalUserId?: { externalUserId: string };
            userId_channel?: { userId: string };
          };
        }) => {
          const found =
            bindings.find((binding) =>
              where.id !== undefined
                ? binding.id === where.id
                : where.userId_channel !== undefined
                  ? binding.userId === where.userId_channel.userId
                  : binding.externalUserId === where.channel_externalUserId?.externalUserId,
            ) ?? null;
          return found === null
            ? null
            : { ...found, user: { disabledAt: locked ? new Date() : null } };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const before = bindings.length;
        for (let index = bindings.length - 1; index >= 0; index -= 1) {
          if (bindings[index]?.userId === where.userId) bindings.splice(index, 1);
        }
        return { count: before - bindings.length };
      }),
      create: vi.fn(async ({ data }: { data: Partial<Binding> }) => {
        const binding: Binding = {
          id: `bind_${bindings.length + 1}`,
          channel: 'TELEGRAM',
          userId: '',
          externalUserId: '',
          externalChatId: '',
          workspaceId: null,
          conversationId: null,
          createdAt: new Date(),
          lastInboundAt: null,
          newConversationAfterMinutes: 120,
          ...data,
        };
        bindings.push(binding);
        return binding;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Binding> }) => {
        const binding = bindings.find((entry) => entry.id === where.id);
        if (binding !== undefined) Object.assign(binding, data);
        return binding;
      }),
    },
    user: {
      findUnique: vi.fn(async () => ({ locale: 'de', disabledAt: locked ? new Date() : null })),
    },
    attentionItem: {
      findUnique: vi.fn(async () => ({
        title: 'Seite veröffentlichen?',
        options: [
          { id: 'yes', label: 'Ja' },
          { id: 'no', label: 'Nein' },
        ],
        subject: null,
        resolution: null,
        settledById: null,
        ...options.attention,
      })),
    },
    aiRun: {
      findFirst: vi.fn(async () => (openRun ? { id: 'run_open', createdAt: new Date() } : null)),
    },
    aiConversation: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        options.conversationExists === true
          ? {
              id: where.id,
              lastMessageAt: conversationLastMessageAt,
              runs:
                lastRunFinishedAt === null
                  ? []
                  : [{ finishedAt: lastRunFinishedAt, cancelledAt: null }],
            }
          : null,
      ),
    },
    // The workspace's on demand rule pages, whose titles are commands (issue #458).
    document: { findMany: vi.fn(async () => [{ id: 'doc_rezept1', title: 'Rezept' }]) },
    workspaceMember: {
      findMany: vi.fn(async () => [
        { position: 0, createdAt: new Date(), workspace: { id: 'ws_00000001', name: 'Team' } },
      ]),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };

  const requests: { method: string; path: string; body: unknown }[] = [];
  let failPost: ExocortexApiError | null = null;
  const api: ExocortexApiClient = {
    request: vi.fn(async (input: { method: string; path: string; body?: unknown }) => {
      requests.push({ method: input.method, path: input.path, body: input.body });
      if (input.path === '/api/ai/conversations') {
        return { conversation: { id: 'conv_00000001' } };
      }
      if (input.path.endsWith('/messages')) {
        if (failPost !== null) throw failPost;
        return { run: { id: 'run_00000001' }, command: null, userMessage: null };
      }
      return {};
    }),
    upload: vi.fn(
      async (input: { path: string; filename: string; contentType: string; bytes: Uint8Array }) => {
        const refusal = options.uploadRefusals?.[input.filename];
        if (refusal !== undefined) {
          throw new ExocortexApiError(refusal.code, 'refused', 400, null, refusal.details);
        }
        uploads.push({
          path: input.path,
          filename: input.filename,
          contentType: input.contentType,
          bytes: input.bytes.byteLength,
        });
        return {
          attachment: {
            id: `att_${String(uploads.length).padStart(7, '0')}`,
            filename: input.filename,
            mimeType: 'image/jpeg',
            byteSize: input.bytes.byteLength,
            description: null,
            textState: 'none',
            screening: null,
            createdAt: new Date().toISOString(),
          },
        };
      },
    ),
  } as unknown as ExocortexApiClient;

  const telegram: TelegramClient = {
    sendMessage: vi.fn(),
    sendChatAction: vi.fn(async () => ({ ok: true }) as const),
    answerCallbackQuery: vi.fn(async () => ({ ok: true }) as const),
    editMessageText: vi.fn(async () => ({ ok: true }) as const),
    removeKeyboard: vi.fn(async () => ({ ok: true }) as const),
    sendFile: vi.fn(),
    downloadFile: vi.fn(async ({ fileId }: { fileId: string; maxBytes: number }) => {
      downloads.push(fileId);
      const bytes = options.files?.[fileId];
      return bytes === undefined
        ? ({ ok: false, reason: 'retry', detail: 'network' } as const)
        : ({ ok: true, bytes: Buffer.from(bytes) } as const);
    }),
  };

  const enqueue = vi.fn(async (..._args: unknown[]) => 'job');
  const process = createChannelInboundProcessor({
    prisma: prisma as unknown as PrismaClient,
    queues: { enqueue } as unknown as QueueRegistry,
    apiClientFor: () => api,
    approvalClientFor,
    appUrl: 'https://example.test',
    logger,
    telegram,
    voice: options.voice ?? null,
    now: () => clock,
  });

  let nextUpdate = 100;
  function receive(input: Partial<Row>): Row {
    nextUpdate += 1;
    const row: Row = {
      id: `upd_${nextUpdate}`,
      channel: 'TELEGRAM',
      updateId: BigInt(nextUpdate),
      externalChatId: '4242',
      externalUserId: '4242',
      externalMessageId: '1',
      chatType: 'private',
      kind: 'text',
      text: 'Hallo',
      status: 'PENDING',
      outcome: null,
      userId: null,
      conversationId: null,
      runId: null,
      fileId: null,
      fileSize: null,
      fileName: null,
      fileDuration: null,
      mediaGroupId: null,
      attachmentId: null,
      callbackQueryId: null,
      callbackDataHash: null,
      startedAfterPauseMinutes: null,
      receivedAt: clock,
      processedAt: null,
      ...input,
    };
    updates.push(row);
    return row;
  }
  const handle = (row: Row) =>
    process({ payload: { correlationId: 'c', kind: 'update', updateRowId: row.id } });
  const redraw = (row: Row, attentionItemId: string) =>
    process({
      payload: {
        correlationId: 'c',
        kind: 'approval_notice',
        updateRowId: row.id,
        attentionItemId,
      },
    });

  return {
    prisma,
    telegram,
    approvalCalls,
    lock() {
      locked = true;
    },
    transcriptions,
    updates,
    bindings,
    deliveries,
    events,
    codes,
    requests,
    uploads,
    downloads,
    enqueue,
    receive,
    handle,
    redraw,
    drain: (bindingId: string) =>
      process({ payload: { correlationId: 'c', kind: 'drain', bindingId } }),
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
    link(): Binding {
      const binding: Binding = {
        id: 'bind_1',
        userId: 'user_0000001',
        channel: 'TELEGRAM',
        externalUserId: '4242',
        externalChatId: '4242',
        workspaceId: null,
        conversationId: null,
        createdAt: new Date(),
        lastInboundAt: null,
        newConversationAfterMinutes: 120,
      };
      bindings.push(binding);
      return binding;
    },
    /** The conversation's newest message was this long before the clock (issue #426). */
    lastMessageAgo(ms: number) {
      conversationLastMessageAt = new Date(clock.getTime() - ms);
    },
    /** The conversation's newest run ended this long before the clock, with no message. */
    lastRunEndedAgo(ms: number) {
      lastRunFinishedAt = new Date(clock.getTime() - ms);
    },
    setOpenRun(value: boolean) {
      openRun = value;
    },
    failPostWith(error: ExocortexApiError | null) {
      failPost = error;
    },
  };
}

describe('a pressed approval button (ADR-137)', () => {
  const press = (w: ReturnType<typeof world>, overrides: Partial<Row> = {}): Row =>
    w.receive({
      kind: 'callback',
      text: null,
      externalMessageId: '55',
      callbackQueryId: 'cbq_1',
      callbackDataHash: 'a'.repeat(64),
      ...overrides,
    });

  it('carries a press of a linked chat to the API, answers it and shows what was chosen', async () => {
    const w = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'yes' },
    });
    w.link();
    const row = press(w);
    await w.handle(row);
    expect(w.approvalCalls).toEqual([
      { userId: 'user_0000001', path: `/api/channels/telegram/approvals/${row.id}` },
    ]);
    expect(row).toMatchObject({
      status: 'DONE',
      outcome: 'approval_answered',
      callbackDataHash: null,
    });
    expect(w.telegram.answerCallbackQuery).toHaveBeenCalledWith({
      callbackQueryId: 'cbq_1',
      text: 'Erledigt.',
    });
    const edit = vi.mocked(w.telegram.editMessageText).mock.calls[0]?.[0];
    expect(edit).toMatchObject({ chatId: '4242', messageId: '55', html: true });
    expect(edit?.text).toContain('Deine Antwort: Ja');
    // Nothing is posted into the conversation: a press is not a message.
    expect(w.requests).toEqual([]);
  });

  it('answers "Ausführen" on a refused call at once and draws its outcome in later (issue #441)', async () => {
    const attention = {
      subject: { kind: 'call' },
      resolution: { optionId: 'execute', callOutcome: 'pending' } as Record<string, unknown>,
      settledById: 'user_0000001',
    };
    const w = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'execute' },
      attention,
      conversationExists: true,
    });
    w.link();
    const row = press(w);
    await w.handle(row);
    // The API is asked without waiting for the call: no long timeout any more.
    expect(w.approvalCalls).toEqual([
      { userId: 'user_0000001', path: `/api/channels/telegram/approvals/${row.id}` },
    ]);
    expect(w.telegram.answerCallbackQuery).toHaveBeenCalledWith({
      callbackQueryId: 'cbq_1',
      text: 'Freigegeben. Der Aufruf läuft, das Ergebnis erscheint gleich in dieser Nachricht.',
    });
    const first = vi.mocked(w.telegram.editMessageText).mock.calls[0]?.[0];
    expect(first?.text).toContain('Der Aufruf wartet darauf, ausgeführt zu werden.');

    // The next message of the same chat goes through while the call runs.
    const next = w.receive({ text: 'Und sonst?' });
    await w.handle(next);
    expect(next.status).toBe('DONE');

    // The call ends: the worker queues the notice again, and it says what happened.
    attention.resolution = { optionId: 'execute', callOutcome: 'executed' };
    await w.redraw(row, 'att_0000001');
    const last = vi.mocked(w.telegram.editMessageText).mock.calls.at(-1)?.[0];
    expect(last).toMatchObject({ chatId: '4242', messageId: '55', html: true });
    expect(last?.text).toContain('Der Aufruf wurde ausgeführt.');
    // Never the call's answer: a notice names, it carries no content.
    expect(last?.text).not.toContain('eingetragen');
  });

  it('draws a notice again only for the person who answered it, in their own chat', async () => {
    const attention = {
      subject: { kind: 'call' },
      resolution: { optionId: 'execute', callOutcome: 'executed' },
      settledById: 'user_0000002',
    };
    const w = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'execute' },
      attention,
    });
    w.link();
    const row = press(w);
    await w.handle(row);
    const before = vi.mocked(w.telegram.editMessageText).mock.calls.length;
    await w.redraw(row, 'att_0000001');
    expect(vi.mocked(w.telegram.editMessageText).mock.calls).toHaveLength(before);
  });

  it('says only "no longer valid" for every refusal, and takes the buttons away', async () => {
    const refused = world();
    refused.link();
    const row = press(refused);
    await refused.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'approval_invalid' });
    expect(refused.telegram.answerCallbackQuery).toHaveBeenCalledWith({
      callbackQueryId: 'cbq_1',
      text: 'Dieser Knopf ist nicht mehr gültig.',
    });
    expect(refused.telegram.removeKeyboard).toHaveBeenCalledWith({
      chatId: '4242',
      messageId: '55',
    });
    expect(refused.telegram.editMessageText).not.toHaveBeenCalled();

    // A stranger's press never reaches the API, and hears no linking hint.
    const stranger = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'yes' },
    });
    const foreign = press(stranger);
    await stranger.handle(foreign);
    expect(stranger.approvalCalls).toEqual([]);
    expect(foreign).toMatchObject({ status: 'IGNORED', outcome: 'unknown_sender' });
    expect(stranger.deliveries).toEqual([]);
    expect(stranger.events.find((event) => event.kind === 'approval_refused')?.detail).toBe(
      'unknown_sender',
    );

    // A locked account's press neither.
    const locked = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'yes' },
    });
    locked.link();
    locked.lock();
    await locked.handle(press(locked));
    expect(locked.approvalCalls).toEqual([]);

    // A press in a group is not answered at all.
    const group = world();
    group.link();
    const inGroup = press(group, { chatType: 'group', externalChatId: '-100' });
    await group.handle(inGroup);
    expect(group.approvalCalls).toEqual([]);
    expect(group.telegram.answerCallbackQuery).not.toHaveBeenCalled();

    // A value that was not an approval button's shape never reaches the API.
    const shapeless = world({
      approval: { outcome: 'answered', attentionItemId: 'att_0000001', optionId: 'yes' },
    });
    shapeless.link();
    await shapeless.handle(press(shapeless, { callbackDataHash: null }));
    expect(shapeless.approvalCalls).toEqual([]);
  });

  it('names a stale approval as not given, and a failed call as not known', async () => {
    const stale = world({
      approval: { outcome: 'stale', attentionItemId: 'att_0000001', optionId: 'yes' },
    });
    stale.link();
    const row = press(stale);
    await stale.handle(row);
    expect(row.outcome).toBe('approval_stale');
    expect(vi.mocked(stale.telegram.editMessageText).mock.calls[0]?.[0].text).toContain(
      'Nicht freigegeben',
    );

    const failing = world({ approval: new Error('down') });
    failing.link();
    const failed = press(failing);
    await failing.handle(failed);
    expect(failed).toMatchObject({ status: 'FAILED', outcome: 'approval_failed' });
    expect(failing.telegram.editMessageText).not.toHaveBeenCalled();
  });
});

describe('channel inbound', () => {
  it('answers nothing in a group or a chat that is not the sender’s own', async () => {
    const w = world();
    const row = w.receive({ chatType: 'supergroup', externalChatId: '-100' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'not_private' });
    expect(w.deliveries).toEqual([]);
  });

  it('processes a message once, however often its job runs', async () => {
    const w = world();
    w.link();
    const row = w.receive({ text: 'Recherchiere X' });
    await w.handle(row);
    await w.handle(row);
    expect(w.requests.filter((request) => request.path.endsWith('/messages'))).toHaveLength(1);
  });

  it('tells a stranger only how linking works, once an hour, and records the refusal', async () => {
    const w = world();
    await w.handle(w.receive({ text: 'Zeig mir die Seiten von Johanna' }));
    await w.handle(w.receive({ text: 'noch mal' }));
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]).toMatchObject({ userId: null, externalChatId: '4242' });
    expect(w.deliveries[0]?.text).not.toMatch(/Johanna|Team|ws_/);
    expect(w.events.find((event) => event.kind === 'sender_refused')?.count).toBe(2);
    expect(w.requests).toEqual([]);
  });

  it('links the chat to whoever made the code, and the code works once', async () => {
    const w = world();
    w.codes.push({
      id: 'code_1',
      userId: 'user_0000001',
      channel: 'TELEGRAM',
      codeHash: hashChannelPairingCode('ABCD2345'),
      expiresAt: new Date(Date.now() + 60_000),
    });
    await w.handle(w.receive({ kind: 'command', text: '/start abcd-2345' }));
    expect(w.bindings).toHaveLength(1);
    expect(w.bindings[0]).toMatchObject({ userId: 'user_0000001', externalUserId: '4242' });
    expect(w.codes).toEqual([]);
    expect(w.events.map((event) => event.kind)).toContain('linked');

    const other = world();
    await other.handle(
      other.receive({
        kind: 'command',
        text: '/start ABCD2345',
        externalUserId: '9',
        externalChatId: '9',
      }),
    );
    expect(other.bindings).toEqual([]);
  });

  it('refuses an expired or unknown code, and stops answering after five wrong ones', async () => {
    const w = world();
    w.codes.push({
      id: 'code_1',
      userId: 'user_0000001',
      channel: 'TELEGRAM',
      codeHash: hashChannelPairingCode('ABCD2345'),
      // Well before the world's clock, which was read a moment earlier: a
      // millisecond would race it and sometimes leave the code valid.
      expiresAt: new Date(Date.now() - 60_000),
    });
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await w.handle(w.receive({ kind: 'command', text: '/start ABCD2345' }));
    }
    expect(w.bindings).toEqual([]);
    expect(w.updates.at(-1)?.outcome).toBe('code_limit');
  });

  it('refuses a forward and a medium politely, and posts nothing', async () => {
    const w = world();
    w.link();
    await w.handle(w.receive({ kind: 'forward', text: null }));
    await w.handle(w.receive({ kind: 'media', text: null }));
    expect(w.requests).toEqual([]);
    expect(w.deliveries).toHaveLength(2);
  });

  it('posts a message as the person into a conversation of their workspace, with no page', async () => {
    const w = world();
    w.link();
    const row = w.receive({ text: 'Recherchiere X' });
    await w.handle(row);
    expect(w.requests[0]).toMatchObject({
      method: 'POST',
      path: '/api/ai/conversations',
      body: { workspaceId: 'ws_00000001', documentId: null },
    });
    expect(w.requests[1]).toMatchObject({
      path: '/api/ai/conversations/conv_00000001/messages',
      body: { content: 'Recherchiere X', documentId: null },
    });
    expect(row).toMatchObject({ status: 'DONE', runId: 'run_00000001', text: null });
    expect(w.bindings[0]?.conversationId).toBe('conv_00000001');
  });

  it('holds messages behind an open run, says so once, and posts them together afterwards', async () => {
    const w = world({ openRun: true, conversationExists: true });
    const binding = w.link();
    binding.conversationId = 'conv_00000001';
    const first = w.receive({ text: 'eins' });
    const second = w.receive({ text: 'zwei' });
    await w.handle(first);
    await w.handle(second);
    expect([first.status, second.status]).toEqual(['WAITING', 'WAITING']);
    expect(w.deliveries).toHaveLength(1);

    w.setOpenRun(false);
    await createDrain(w, binding.id);
    const posted = w.requests.find((request) => request.path.endsWith('/messages'));
    expect(posted?.body).toEqual({ content: 'eins\n\nzwei', documentId: null });
    expect([first.status, second.status]).toEqual(['DONE', 'DONE']);
  });

  it('waits again when the browser started a run in the meantime', async () => {
    const w = world();
    w.link();
    w.failPostWith(new ExocortexApiError('ai_conversation_locked', 'locked', 409, null));
    const row = w.receive({ text: 'drei' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'WAITING', text: 'drei' });
  });

  it('cancels the open run and drops what waited behind it', async () => {
    const w = world({ openRun: true, conversationExists: true });
    const binding = w.link();
    binding.conversationId = 'conv_00000001';
    const waiting = w.receive({ text: 'später', status: 'WAITING' });
    await w.handle(w.receive({ kind: 'command', text: '/cancel' }));
    expect(w.requests.some((request) => request.path === '/api/ai/runs/run_open/cancel')).toBe(
      true,
    );
    expect(waiting).toMatchObject({ status: 'IGNORED', outcome: 'cancelled', text: null });
  });
});

describe('channel inbound: a new conversation after a pause (issue #426)', () => {
  const HOUR = 60 * 60 * 1000;
  const created = (w: ReturnType<typeof world>) =>
    w.requests.filter((request) => request.path === '/api/ai/conversations');
  const posted = (w: ReturnType<typeof world>) =>
    w.requests.filter((request) => request.path.endsWith('/messages'));

  function continuing(pauseMinutes = 120) {
    const w = world({ conversationExists: true });
    const binding = w.link();
    binding.conversationId = 'conv_previous';
    binding.newConversationAfterMinutes = pauseMinutes;
    return { w, binding };
  }

  it('continues the conversation just before the pause is over', async () => {
    const { w, binding } = continuing();
    w.lastMessageAgo(2 * HOUR - 1);
    const row = w.receive({ text: 'Und noch etwas dazu' });
    await w.handle(row);
    expect(created(w)).toEqual([]);
    expect(posted(w)[0]?.path).toBe('/api/ai/conversations/conv_previous/messages');
    expect(row).toMatchObject({ status: 'DONE', startedAfterPauseMinutes: null });
    expect(binding.conversationId).toBe('conv_previous');
  });

  it('starts a new conversation once the pause is over, and marks the message for the answer', async () => {
    const { w, binding } = continuing();
    w.lastMessageAgo(2 * HOUR);
    const row = w.receive({ text: 'Ganz anderes Thema' });
    await w.handle(row);
    expect(created(w)).toHaveLength(1);
    expect(posted(w)[0]?.path).toBe('/api/ai/conversations/conv_00000001/messages');
    expect(row).toMatchObject({
      status: 'DONE',
      conversationId: 'conv_00000001',
      startedAfterPauseMinutes: 120,
    });
    expect(binding.conversationId).toBe('conv_00000001');
  });

  it('follows the pause the person chose', async () => {
    const { w } = continuing(30);
    w.lastMessageAgo(31 * 60 * 1000);
    const row = w.receive({ text: 'Neu' });
    await w.handle(row);
    expect(created(w)).toHaveLength(1);
    expect(row.startedAfterPauseMinutes).toBe(30);
  });

  it('never starts one by itself when the pause is 0', async () => {
    const { w } = continuing(0);
    w.lastMessageAgo(30 * 24 * HOUR);
    const row = w.receive({ text: 'Einen Monat später' });
    await w.handle(row);
    expect(created(w)).toEqual([]);
    expect(posted(w)[0]?.path).toBe('/api/ai/conversations/conv_previous/messages');
    expect(row.startedAfterPauseMinutes).toBeNull();
  });

  it('measures to when the message arrived, not to when the worker got to it', async () => {
    const { w } = continuing();
    w.lastMessageAgo(HOUR);
    const row = w.receive({ text: 'Kam rechtzeitig an' });
    // The worker was down for three hours before it read the message.
    w.advance(3 * HOUR);
    await w.handle(row);
    expect(created(w)).toEqual([]);
    expect(row.startedAfterPauseMinutes).toBeNull();
  });

  it('hands a rule page called by its command on as a message, and explains any other word', async () => {
    const { w } = continuing();
    w.lastMessageAgo(5 * 60 * 1000);
    await w.handle(w.receive({ kind: 'command', text: '/rezept Linsensuppe' }));
    expect(posted(w)[0]?.body).toMatchObject({ content: '/rezept Linsensuppe' });
    await w.handle(w.receive({ kind: 'command', text: '/rezepte' }));
    expect(posted(w)).toHaveLength(1);
    expect(w.deliveries.at(-1)?.text).toContain('/new');
  });

  it('keeps /new as it was: the next message starts a new conversation, without the pause line', async () => {
    const { w, binding } = continuing();
    w.lastMessageAgo(5 * 60 * 1000);
    await w.handle(w.receive({ kind: 'command', text: '/new' }));
    expect(binding.conversationId).toBeNull();
    expect(w.deliveries.at(-1)?.text).toContain('neue Unterhaltung');
    const row = w.receive({ text: 'Frisch' });
    await w.handle(row);
    expect(created(w)).toHaveLength(1);
    expect(row.startedAfterPauseMinutes).toBeNull();
  });

  it('counts a run that ended without a message as activity, so a retry stays in its conversation', async () => {
    const { w } = continuing(30);
    // The person asked an hour ago; the run worked until a minute ago and failed.
    w.lastMessageAgo(HOUR);
    w.lastRunEndedAgo(60 * 1000);
    const row = w.receive({ text: 'Versuch es noch einmal' });
    await w.handle(row);
    expect(created(w)).toEqual([]);
    expect(posted(w)[0]?.path).toBe('/api/ai/conversations/conv_previous/messages');
    expect(row.startedAfterPauseMinutes).toBeNull();
  });

  it('keeps the mark of a first try when the post was refused and the message waits again', async () => {
    const { w, binding } = continuing();
    w.lastMessageAgo(3 * HOUR);
    w.failPostWith(new ExocortexApiError('ai_conversation_locked', 'locked', 409, null));
    const row = w.receive({ text: 'Neues Thema' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'WAITING', startedAfterPauseMinutes: 120 });
    expect(binding.conversationId).toBe('conv_00000001');

    // The browser's run in the new conversation is over; the drain posts it.
    w.failPostWith(null);
    w.lastMessageAgo(60 * 1000);
    await w.drain(binding.id);
    expect(row).toMatchObject({
      status: 'DONE',
      conversationId: 'conv_00000001',
      startedAfterPauseMinutes: 120,
    });
  });

  it('holds a message behind an open run however long the pause, and starts nothing new', async () => {
    const { w } = continuing();
    w.setOpenRun(true);
    w.lastMessageAgo(5 * HOUR);
    const row = w.receive({ text: 'Warte' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'WAITING', conversationId: 'conv_previous' });
    expect(created(w)).toEqual([]);
  });
});

describe('channel inbound: photos and documents', () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const messagesPost = (w: ReturnType<typeof world>) =>
    w.requests.filter((request) => request.path.endsWith('/messages'));
  const delayedDrains = (w: ReturnType<typeof world>) =>
    w.enqueue.mock.calls.filter(
      (call) =>
        (call[1] as { kind?: string } | undefined)?.kind === 'drain' &&
        (call[2] as { delay?: number } | undefined)?.delay !== undefined,
    );

  it('makes a photo an attachment of the conversation, uploaded as the person, with its caption', async () => {
    const w = world({ files: { ph_1: JPEG } });
    w.link();
    const row = w.receive({ kind: 'photo', text: 'Was ist das?', fileId: 'ph_1', fileSize: 7 });
    await w.handle(row);
    expect(w.uploads).toEqual([
      {
        path: '/api/ai/conversations/conv_00000001/attachments',
        filename: 'telegram-foto.jpg',
        // Never the type Telegram claimed: the upload reads the bytes.
        contentType: 'application/octet-stream',
        bytes: 7,
      },
    ]);
    expect(messagesPost(w)[0]?.body).toEqual({
      content: 'Was ist das?',
      documentId: null,
      attachmentIds: ['att_0000001'],
    });
    expect(row).toMatchObject({ status: 'DONE', attachmentId: 'att_0000001', text: null });
  });

  it('posts a photo without a caption as a picture alone, and a document under its own name', async () => {
    const w = world({ files: { ph_1: JPEG, doc_1: new TextEncoder().encode('# Notiz') } });
    w.link();
    await w.handle(w.receive({ kind: 'photo', text: null, fileId: 'ph_1' }));
    expect(messagesPost(w)[0]?.body).toEqual({
      content: '',
      documentId: null,
      attachmentIds: ['att_0000001'],
    });
    const document = w.receive({
      kind: 'document',
      text: null,
      fileId: 'doc_1',
      fileName: 'Plan.md',
    });
    await w.handle(document);
    expect(w.uploads[1]).toMatchObject({
      filename: 'Plan.md',
      contentType: 'application/octet-stream',
    });
    expect(document).toMatchObject({ status: 'DONE', fileName: null });
  });

  it('gathers the photos of an album into one message and one run', async () => {
    const w = world({ files: { a: JPEG, b: JPEG, c: JPEG } });
    const binding = w.link();
    const rows = [
      w.receive({ kind: 'photo', text: 'Urlaub', fileId: 'a', mediaGroupId: 'album_1' }),
      w.receive({ kind: 'photo', text: null, fileId: 'b', mediaGroupId: 'album_1' }),
      w.receive({ kind: 'photo', text: null, fileId: 'c', mediaGroupId: 'album_1' }),
    ];
    for (const row of rows) await w.handle(row);
    // Nothing is posted while the album may still grow, and nothing fetched.
    expect(messagesPost(w)).toEqual([]);
    expect(w.downloads).toEqual([]);
    expect(rows.map((row) => row.status)).toEqual(['WAITING', 'WAITING', 'WAITING']);
    // Only the last one, with nobody behind it, asks to be woken.
    expect(delayedDrains(w)).toHaveLength(1);

    // Too early: still gathering.
    await w.drain(binding.id);
    expect(messagesPost(w)).toEqual([]);

    w.advance(2_000);
    await w.drain(binding.id);
    expect(messagesPost(w)).toHaveLength(1);
    expect(messagesPost(w)[0]?.body).toEqual({
      content: 'Urlaub',
      documentId: null,
      attachmentIds: ['att_0000001', 'att_0000002', 'att_0000003'],
    });
    expect(w.uploads.map((upload) => upload.filename)).toEqual([
      'telegram-foto.jpg',
      'telegram-foto-2.jpg',
      'telegram-foto-3.jpg',
    ]);
    expect(rows.map((row) => row.status)).toEqual(['DONE', 'DONE', 'DONE']);
  });

  it('lets a text that arrives while an album gathers wait with it', async () => {
    const w = world({ files: { a: JPEG } });
    const binding = w.link();
    await w.handle(w.receive({ kind: 'photo', text: null, fileId: 'a', mediaGroupId: 'album_2' }));
    const text = w.receive({ text: 'und dazu: was siehst du?' });
    await w.handle(text);
    expect(text.status).toBe('WAITING');
    w.advance(2_000);
    await w.drain(binding.id);
    expect(messagesPost(w)[0]?.body).toMatchObject({
      content: 'und dazu: was siehst du?',
      attachmentIds: ['att_0000001'],
    });
  });

  it('refuses a file over the 20 MB Telegram hands over without fetching it, and says where it fits', async () => {
    const w = world({ files: { big: JPEG } });
    w.link();
    const row = w.receive({
      kind: 'document',
      text: 'Lies das',
      fileId: 'big',
      fileName: 'gross.pdf',
      fileSize: 25 * 1024 * 1024,
    });
    await w.handle(row);
    expect(w.downloads).toEqual([]);
    // A caption alone asks about a file the assistant cannot see: nothing is posted.
    expect(messagesPost(w)).toEqual([]);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'file_refused', text: null });
    const said = w.deliveries.at(-1)?.text ?? '';
    expect(said).toContain('20 MB');
    expect(said).toContain('https://example.test/chats');
  });

  it('posts what could be read and names what could not, by the upload’s own refusal', async () => {
    const w = world({
      files: { ok: JPEG, odd: new Uint8Array([0, 1, 2]) },
      uploadRefusals: { 'film.mkv': { code: 'unsupported_media_type' } },
    });
    w.link();
    const binding = w.bindings[0]!;
    await w.handle(w.receive({ kind: 'photo', text: 'Bild', fileId: 'ok', mediaGroupId: 'g' }));
    await w.handle(
      w.receive({
        kind: 'document',
        text: null,
        fileId: 'odd',
        fileName: 'film.mkv',
        mediaGroupId: 'g',
      }),
    );
    w.advance(2_000);
    await w.drain(binding.id);
    expect(messagesPost(w)[0]?.body).toMatchObject({ attachmentIds: ['att_0000001'] });
    expect(w.deliveries.at(-1)?.text).toContain('Dateityp');
  });

  it('stops fetching once the message carries as many files as a run reads', async () => {
    const w = world({
      files: { a: JPEG, b: JPEG, c: JPEG },
      uploadRefusals: {
        'telegram-foto-2.jpg': { code: 'ai_chat_attachments_limit', details: { limit: 1 } },
      },
    });
    const binding = w.link();
    for (const id of ['a', 'b', 'c']) {
      await w.handle(w.receive({ kind: 'photo', text: null, fileId: id, mediaGroupId: 'g2' }));
    }
    w.advance(2_000);
    await w.drain(binding.id);
    expect(w.downloads).toEqual(['a', 'b']);
    expect(messagesPost(w)[0]?.body).toMatchObject({ attachmentIds: ['att_0000001'] });
    expect(w.deliveries.at(-1)?.text).toContain('höchstens eine Datei');
  });

  it('tells the person when Telegram did not hand a file over, and posts nothing', async () => {
    const w = world({ files: {} });
    w.link();
    const row = w.receive({ kind: 'photo', text: null, fileId: 'gone' });
    await w.handle(row);
    expect(messagesPost(w)).toEqual([]);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'file_refused' });
    expect(w.deliveries.at(-1)?.text).toContain('noch einmal');
  });

  it('uses a file again that an interrupted try already uploaded, instead of a second copy', async () => {
    const w = world({
      files: { a: JPEG },
      unsentAttachments: ['att_earlier'],
      conversationExists: true,
    });
    const binding = w.link();
    binding.conversationId = 'conv_00000001';
    const row = w.receive({
      kind: 'photo',
      text: 'nochmal',
      fileId: 'a',
      attachmentId: 'att_earlier',
    });
    await w.handle(row);
    expect(w.downloads).toEqual([]);
    expect(w.uploads).toEqual([]);
    expect(messagesPost(w)[0]?.body).toMatchObject({ attachmentIds: ['att_earlier'] });
  });

  it('refuses other media and fetches nothing', async () => {
    const w = world({ files: { v: JPEG } });
    w.link();
    const video = w.receive({ kind: 'media', text: null });
    await w.handle(video);
    expect(video).toMatchObject({ status: 'IGNORED', outcome: 'media' });
    expect(w.deliveries.map((delivery) => delivery.text)).toEqual([
      expect.stringContaining('Videos'),
    ]);
    expect(w.downloads).toEqual([]);
    expect(w.requests).toEqual([]);
  });
});

/**
 * Voice messages over Telegram (issue #211, ADR-136): nothing is fetched
 * until the gate holds; what was heard becomes the message's text, the bot
 * says what it understood, and the audio is never stored.
 */
describe('channel inbound: voice messages', () => {
  const OPEN_GATE: TranscriptionGate = {
    allowed: true,
    terms: { provider: 'openrouter', model: 'openai/whisper-large-v3-turbo', noRetention: true },
    consent: null,
    consentCurrent: true,
    workspaceEnabled: true,
    payer: { scope: 'SYSTEM', refusal: null },
    blockedBy: null,
  };

  function voiceWith(
    gate: Partial<TranscriptionGate>,
    heard = 'Bitte fass meine Notizen zusammen',
  ) {
    const transcribe = vi.fn(async (_input: Parameters<ChannelVoice['transcribe']>[0]) =>
      Promise.resolve({ outcome: 'ready' as const, text: heard }),
    );
    const voice: ChannelVoice = {
      gate: vi.fn(async () => Promise.resolve({ ...OPEN_GATE, ...gate })),
      transcribe,
    };
    return { voice, transcribe };
  }

  it('without a consent answers with the link and never downloads the file', async () => {
    const { voice, transcribe } = voiceWith({
      consentCurrent: false,
      blockedBy: 'consent_required',
    });
    const w = world({ files: { v1: new Uint8Array([1, 2, 3]) }, voice });
    w.link();
    const row = w.receive({ kind: 'voice', text: null, fileId: 'v1', fileDuration: 4 });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'voice_consent_required' });
    expect(w.downloads).toEqual([]);
    expect(transcribe).not.toHaveBeenCalled();
    expect(w.requests).toEqual([]);
    expect(w.deliveries.map((delivery) => delivery.text)).toEqual([
      expect.stringContaining('https://example.test/arbeitsbereich?einstellungen=chat'),
    ]);
    expect(w.transcriptions).toEqual([
      expect.objectContaining({
        status: 'FAILED',
        errorCode: 'consent_required',
        source: 'TELEGRAM',
      }),
    ]);
  });

  it('with a consent but switched off in the workspace fetches nothing either', async () => {
    const { voice, transcribe } = voiceWith({ blockedBy: 'unavailable', workspaceEnabled: false });
    const w = world({ files: { v1: new Uint8Array([1]) }, voice });
    w.link();
    const row = w.receive({ kind: 'voice', text: null, fileId: 'v1' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'voice_unavailable' });
    expect(w.downloads).toEqual([]);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('refuses one longer than the limit by Telegram’s own figure, before fetching it', async () => {
    const { voice, transcribe } = voiceWith({});
    const w = world({ files: { v1: new Uint8Array([1]) }, voice });
    w.link();
    const row = w.receive({ kind: 'voice', text: null, fileId: 'v1', fileDuration: 601 });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'voice_too_long' });
    expect(w.downloads).toEqual([]);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('posts what was heard as the person’s message, after saying it back', async () => {
    const { voice, transcribe } = voiceWith({});
    const w = world({ files: { v1: new Uint8Array([7, 7, 7]) }, voice });
    w.link();
    const row = w.receive({ kind: 'voice', text: 'Kontext:', fileId: 'v1', fileDuration: 5 });
    await w.handle(row);
    expect(w.downloads).toEqual(['v1']);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls[0]?.[0]).toMatchObject({
      userId: 'user_0000001',
      declaredSeconds: 5,
    });
    const posted = w.requests.find((request) => request.path.endsWith('/messages'));
    expect(posted?.body).toMatchObject({
      content: 'Kontext:\n\nBitte fass meine Notizen zusammen',
    });
    expect(w.deliveries[0]?.text).toBe('Verstanden: „Bitte fass meine Notizen zusammen“');
    // The handle went with the audio; nothing of it is kept on the row.
    expect(row.fileId).toBeNull();
    expect(row).toMatchObject({ status: 'DONE', outcome: 'posted' });
  });

  it('says so when the call gave no words, and posts nothing', async () => {
    const voice: ChannelVoice = {
      gate: vi.fn(async () => Promise.resolve(OPEN_GATE)),
      transcribe: vi.fn(async () =>
        Promise.resolve({ outcome: 'failed' as const, code: 'empty' as const }),
      ),
    };
    const w = world({ files: { v1: new Uint8Array([1]) }, voice });
    w.link();
    const row = w.receive({ kind: 'voice', text: null, fileId: 'v1' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'voice_empty' });
    expect(w.requests).toEqual([]);
    expect(w.deliveries[0]?.text).toContain('keine Worte');
  });

  it('refuses voice as switched off where the worker has no voice at all', async () => {
    const w = world({ files: { v1: new Uint8Array([1]) } });
    w.link();
    const row = w.receive({ kind: 'voice', text: null, fileId: 'v1' });
    await w.handle(row);
    expect(row).toMatchObject({ status: 'IGNORED', outcome: 'voice_disabled' });
    expect(w.downloads).toEqual([]);
  });
});

async function createDrain(w: ReturnType<typeof world>, bindingId: string): Promise<void> {
  const process = createChannelInboundProcessor({
    prisma: w.prisma as unknown as PrismaClient,
    queues: { enqueue: w.enqueue } as unknown as QueueRegistry,
    apiClientFor: () =>
      ({
        request: async (input: { method: string; path: string; body?: unknown }) => {
          w.requests.push({ method: input.method, path: input.path, body: input.body });
          return { run: { id: 'run_00000002' }, command: null, userMessage: null };
        },
      }) as unknown as ExocortexApiClient,
    appUrl: 'https://example.test',
    logger,
  });
  await process({ payload: { correlationId: 'c', kind: 'drain', bindingId } });
}
