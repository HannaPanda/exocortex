import { describe, expect, it, vi } from 'vitest';

import { hashChannelPairingCode, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type QueueRegistry } from '@exocortex/queue';

import { createChannelInboundProcessor } from './inbound';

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

function world(options: { openRun?: boolean; conversationExists?: boolean } = {}) {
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

  const prisma = {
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
          where: { id?: string; channel_externalUserId?: { externalUserId: string } };
        }) =>
          bindings.find((binding) =>
            where.id !== undefined
              ? binding.id === where.id
              : binding.externalUserId === where.channel_externalUserId?.externalUserId,
          ) ?? null,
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
    user: { findUnique: vi.fn(async () => ({ locale: 'de', disabledAt: null })) },
    aiRun: {
      findFirst: vi.fn(async () => (openRun ? { id: 'run_open', createdAt: new Date() } : null)),
    },
    aiConversation: {
      findFirst: vi.fn(async () =>
        options.conversationExists === true ? { id: 'conv_00000001' } : null,
      ),
    },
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
  } as unknown as ExocortexApiClient;

  const enqueue = vi.fn(async () => 'job');
  const process = createChannelInboundProcessor({
    prisma: prisma as unknown as PrismaClient,
    queues: { enqueue } as unknown as QueueRegistry,
    apiClientFor: () => api,
    appUrl: 'https://example.test',
    logger,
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
      receivedAt: new Date(),
      processedAt: null,
      ...input,
    };
    updates.push(row);
    return row;
  }
  const handle = (row: Row) =>
    process({ payload: { correlationId: 'c', kind: 'update', updateRowId: row.id } });

  return {
    prisma,
    updates,
    bindings,
    deliveries,
    events,
    codes,
    requests,
    enqueue,
    receive,
    handle,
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
      };
      bindings.push(binding);
      return binding;
    },
    setOpenRun(value: boolean) {
      openRun = value;
    },
    failPostWith(error: ExocortexApiError) {
      failPost = error;
    },
  };
}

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
      expiresAt: new Date(Date.now() - 1),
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
