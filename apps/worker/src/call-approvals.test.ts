import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  CALL_APPROVAL_TOOL_NAME,
  callApprovalSubjectSchema,
  canonicalJson,
  MAX_OPEN_CALL_APPROVALS_PER_RUN,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { callApprovalHash, canonicalArguments, createCallApprovals } from './call-approvals';
import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import { createToolRunner, type CreateToolRunnerInput } from './tool-runner';

/**
 * The loop's half of laying a refused call before the person (issue #427,
 * ADR-141), with a fake database: which refusals freeze a call, that only the
 * number travels from the model, and that the item carries exactly the
 * frozen call.
 */

const logger: Logger = createLogger({ name: 'call-approvals-test', level: 'silent' });

const WRITE: ExternalToolBinding = {
  functionName: 'mcp_health__log_meal',
  toolId: 'tool-2',
  serverId: 'server-1',
  serverKey: 'health',
  serverName: 'Health-App',
  toolName: 'log_meal',
  title: 'Mahlzeit eintragen',
  description: 'Trägt eine Mahlzeit ein.',
  inputSchema: { type: 'object' },
  access: 'write',
  confirmEachCall: false,
  fingerprint: 'fp-2',
};
const READ: ExternalToolBinding = {
  ...WRITE,
  functionName: 'mcp_health__get_weight',
  toolId: 'tool-1',
  toolName: 'get_weight',
  title: 'Gewicht abrufen',
  access: 'read',
  confirmEachCall: false,
  fingerprint: 'fp-1',
};

function fakeSource() {
  const calls: { functionName: string; args: Record<string, unknown> }[] = [];
  const source: ExternalToolSource = {
    tools: [READ, WRITE],
    call: (target, args) => {
      calls.push({ functionName: target.functionName, args });
      return Promise.resolve({ kind: 'answered', isError: false, text: '72 kg', trusted: false });
    },
  };
  return { source, calls };
}

/** Approvals already settled, as `callApprovalOnItsWay` reads them (issue #441). */
const settledCalls: { blocking: boolean; resolution: Record<string, unknown> }[] = [];

/** Just enough of Prisma for raising and counting attention items. */
function fakePrisma(openAlready = 0, openInConversation = 'conv-1', openBlocking = true) {
  const raised: Record<string, unknown>[] = [];
  const keys = new Set<string>();
  const locks: string[] = [];
  const prisma = {
    $transaction: <T>(work: (tx: unknown) => Promise<T>) => work(prisma),
    $queryRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
      locks.push(String(values[0]));
      return Promise.resolve([]);
    },
    attentionItem: {
      findFirst: () =>
        Promise.resolve({ blocking: openBlocking, aiRun: { conversationId: openInConversation } }),
      count: () => Promise.resolve(openAlready + raised.length),
      findMany: () => Promise.resolve(settledCalls),
      createManyAndReturn: (input: { data: Record<string, unknown>[] }) => {
        const created = input.data.filter((row) => {
          const key = row.dedupeKey as string;
          if (keys.has(key)) return false;
          keys.add(key);
          return true;
        });
        raised.push(...created);
        return Promise.resolve(created.map((_, index) => ({ id: `att-${String(index)}` })));
      },
    },
    user: { findUnique: () => Promise.resolve({ locale: 'de' }) },
  } as unknown as PrismaClient & { $transaction: unknown };
  return { prisma: prisma as unknown as PrismaClient, raised, locks };
}

function runnerWith(
  overrides: Partial<CreateToolRunnerInput> & {
    openAlready?: number;
    openInConversation?: string;
    openBlocking?: boolean;
  } = {},
): {
  runner: ReturnType<typeof createToolRunner>;
  raised: Record<string, unknown>[];
  calls: { functionName: string; args: Record<string, unknown> }[];
  locks: string[];
} {
  const { source, calls } = fakeSource();
  const { prisma, raised, locks } = fakePrisma(
    overrides.openAlready,
    overrides.openInConversation,
    overrides.openBlocking,
  );
  const runner = createToolRunner({
    apiUrl: 'http://127.0.0.1:1',
    serviceTokenSecret: randomBytes(32).toString('hex'),
    serviceTokenTtlSeconds: 60,
    userId: 'user-1',
    includeMutating: true,
    mutationPolicy: 'guarded',
    writeMode: 'direct',
    webFetchesPerRun: 0,
    taskText: 'Trag meine Mahlzeit ein.',
    requiredDomains: [],
    allowedDomains: null,
    confinedWorkspaceId: null,
    confinedPageRootId: null,
    externalTools: source,
    toolCallTimeoutMs: 1_000,
    agentSession: { externalId: 'ai-run-run-1', label: 'eXocortex KI' },
    runId: 'run-1',
    chatRun: true,
    callApprovals: createCallApprovals({
      prisma,
      bus: null,
      run: { id: 'run-1', workspaceId: 'ws-1', createdById: 'user-1', conversationId: 'conv-1' },
      externalTools: source,
      logger,
      now: () => new Date('2026-12-21T10:00:00.000Z'),
    }),
    logger,
    ...overrides,
  });
  return { runner, raised, calls, locks };
}

function call(name: string, args: Record<string, unknown> = {}) {
  return { name, argumentsJson: JSON.stringify(args), correlationId: 'corr-1' };
}

describe('laying a refused call before the person', () => {
  it('freezes an external write the lock refused and raises exactly that call', async () => {
    const { runner, raised, calls } = runnerWith();
    await runner.run(call('mcp_health__get_weight'));
    const refused = await runner.run(call('mcp_health__log_meal', { meal: 'Suppe', kcal: 600 }));
    expect(refused.failureCode).toBe('untrusted_context');
    expect(refused.refusal?.args.ways).toEqual(['approve_call', 'do_it_yourself']);
    expect(refused.refusal?.args.call).toBe(2);
    expect(refused.text).toContain(`${CALL_APPROVAL_TOOL_NAME} und call 2`);

    const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
    expect(presented.isError).toBe(false);
    expect(presented.pausesRun).toBe(true);
    expect(calls.map((entry) => entry.functionName)).toEqual(['mcp_health__get_weight']);

    expect(raised).toHaveLength(1);
    const item = raised[0]!;
    expect(item).toMatchObject({
      kind: 'APPROVAL',
      recipientId: 'user-1',
      aiRunId: 'run-1',
      blocking: true,
      noteMode: 'NONE',
      options: [
        { id: 'execute', label: null },
        { id: 'skip', label: null },
      ],
    });
    const subject = callApprovalSubjectSchema.parse(item.subject);
    const frozen = canonicalJson({ meal: 'Suppe', kcal: 600 });
    expect(subject).toEqual({
      kind: 'call',
      tool: 'mcp_health__log_meal',
      arguments: frozen,
      hash: callApprovalHash('mcp_health__log_meal', frozen),
      call: 2,
      expiresAt: '2026-12-22T10:00:00.000Z',
      external: {
        serverId: 'server-1',
        serverName: 'Health-App',
        toolName: 'log_meal',
        toolTitle: 'Mahlzeit eintragen',
        fingerprint: 'fp-2',
      },
    });
    expect(item.dedupeKey).toBe(`call:ws-1:user-1:${subject.hash}`);
  });

  it('takes nothing but the number: extra values are not the call', async () => {
    const { runner, raised } = runnerWith();
    await runner.run(call('mcp_health__get_weight'));
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    const presented = await runner.run(
      call(CALL_APPROVAL_TOOL_NAME, { call: 2, arguments: { kcal: 9_999 } }),
    );
    // The stray field changes nothing: what is raised is what was frozen.
    expect(presented.isError).toBe(false);
    const subject = callApprovalSubjectSchema.parse(raised[0]!.subject);
    expect(subject.arguments).toBe('{"kcal":600}');
  });

  it('freezes a writing tool of the catalogue that no proposal carries', async () => {
    const { runner, raised } = runnerWith();
    runner.noteUntrustedContent('web');
    const refused = await runner.run(
      call('exo_comment_create', { documentId: 'doc12345678', body: 'Danke' }),
    );
    expect(refused.refusal?.args.ways).toEqual(['approve_call', 'do_it_yourself']);
    await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    const subject = callApprovalSubjectSchema.parse(raised[0]!.subject);
    expect(subject).toMatchObject({
      tool: 'exo_comment_create',
      arguments: '{"body":"Danke","documentId":"doc12345678"}',
      external: null,
    });
  });

  it('presents nothing for a number the lock did not refuse', async () => {
    const { runner, raised } = runnerWith();
    await runner.run(call('mcp_health__get_weight'));
    const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    expect(presented.isError).toBe(true);
    expect(presented.failureCode).toBe('call_not_presentable');
    expect(raised).toEqual([]);
  });

  it('never offers an approval for a page write, which keeps its proposal', async () => {
    const { runner } = runnerWith();
    runner.noteUntrustedContent('web');
    const refused = await runner.run(
      call('exo_page_write', { documentId: 'doc-1', markdown: 'x', mode: 'append' }),
    );
    expect(refused.refusal?.args.ways).toEqual(['propose', 'do_it_yourself']);
  });

  it('offers it for no other refusal than the foreign-text lock', async () => {
    for (const overrides of [
      { includeMutating: false },
      { mutationPolicy: 'deny' as const },
      { writeMode: 'read_only' as const },
      { allowedDomains: ['core' as const] },
    ]) {
      const { runner, raised } = runnerWith(overrides);
      runner.noteUntrustedContent('web');
      const refused = await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
      expect(refused.refused || refused.isError).toBe(true);
      expect(refused.refusal?.args.ways ?? []).not.toContain('approve_call');
      await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
      expect(raised).toEqual([]);
    }
  });

  it('offers none to a run that may lay no call before anybody', async () => {
    const { runner } = runnerWith({ callApprovals: null, chatRun: false });
    runner.noteUntrustedContent('web');
    const refused = await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    expect(refused.refusal?.args.ways).toEqual(['do_it_yourself']);
    const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    expect(presented.isError).toBe(true);
  });

  it('keeps the number of open approvals per run small', async () => {
    const { runner, raised } = runnerWith({ openAlready: MAX_OPEN_CALL_APPROVALS_PER_RUN });
    runner.noteUntrustedContent('web');
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    expect(presented.failureCode).toBe('call_approval_limit');
    expect(raised).toEqual([]);
  });

  it('raises the same call once, however often it is laid before the person', async () => {
    const { runner, raised } = runnerWith();
    runner.noteUntrustedContent('web');
    await runner.run(call('mcp_health__log_meal', { kcal: 600, meal: 'Suppe' }));
    // Keys in another order: the same call.
    await runner.run(call('mcp_health__log_meal', { meal: 'Suppe', kcal: 600 }));
    await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    const again = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
    expect(again.text).toContain('schon zur Freigabe vor');
    expect(again.pausesRun).toBe(true);
    expect(raised).toHaveLength(1);
  });

  it('promises no answer for the same call the person typed past in this chat', async () => {
    const { runner } = runnerWith({ openBlocking: false });
    runner.noteUntrustedContent('web');
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    const again = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
    expect(again.text).toContain('Wartet auf dich');
    expect(again.pausesRun).toBeUndefined();
  });

  it('says where the same call already waits when it waits in another chat', async () => {
    const { runner, raised, locks } = runnerWith({ openInConversation: 'conv-2' });
    runner.noteUntrustedContent('web');
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    await runner.run(call('mcp_health__log_meal', { kcal: 600 }));
    await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 1 }));
    const again = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
    // No promise of an answer in this chat: it arrives in the other one.
    expect(again.text).toContain('nicht als offene Frage dieses Chats');
    expect(again.pausesRun).toBeUndefined();
    expect(raised).toHaveLength(1);
    // Counted and raised under the run's own lock.
    expect(locks).toEqual(['call-approvals:run-1', 'call-approvals:run-1']);
  });
  it('does not lay a call before the person again while its approval is on its way (issue #441)', async () => {
    settledCalls.push({
      blocking: true,
      resolution: { optionId: 'execute', callOutcome: 'running' },
    });
    try {
      const { runner, raised } = runnerWith();
      await runner.run(call('mcp_health__get_weight'));
      await runner.run(call('mcp_health__log_meal', { meal: 'Suppe', kcal: 600 }));
      const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
      expect(presented.isError).toBe(false);
      expect(presented.pausesRun).toBeUndefined();
      expect(presented.text).toContain('schon freigegeben');
      expect(raised).toEqual([]);
    } finally {
      settledCalls.length = 0;
    }
  });

  it('lays a work item’s call before the requester through the API, as frozen (issue #441)', async () => {
    const { source } = fakeSource();
    const { prisma, raised } = fakePrisma();
    const sent: { request: Record<string, unknown>; correlationId: string }[] = [];
    let answer: 'raised' | 'open_elsewhere' | 'unavailable' = 'raised';
    const { runner } = runnerWith({
      chatRun: false,
      callApprovals: createCallApprovals({
        prisma,
        bus: null,
        run: { id: 'run-1', workspaceId: 'ws-1', createdById: 'user-1', conversationId: 'conv-1' },
        externalTools: source,
        logger,
        workItemRaiser: (request, correlationId) => {
          sent.push({ request: request as unknown as Record<string, unknown>, correlationId });
          return Promise.resolve({ outcome: answer, attentionItemId: 'att-1' });
        },
      }),
    });
    await runner.run(call('mcp_health__get_weight'));
    const refused = await runner.run(call('mcp_health__log_meal', { meal: 'Suppe', kcal: 600 }));
    expect(refused.refusal?.args.ways).toContain('approve_call');
    const presented = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 2 }));
    expect(presented.pausesRun).toBe(true);
    expect(presented.text).toContain('die den Auftrag gestellt hat');
    // The worker raises nothing itself: the work's own questions do (ADR-067).
    expect(raised).toEqual([]);
    expect(sent).toEqual([
      {
        request: {
          call: 2,
          tool: 'mcp_health__log_meal',
          arguments: '{"kcal":600,"meal":"Suppe"}',
          external: expect.objectContaining({ serverName: 'Health-App', toolName: 'log_meal' }),
        },
        correlationId: 'corr-1',
      },
    ]);

    answer = 'open_elsewhere';
    await runner.run(call('mcp_health__log_meal', { meal: 'Brot', kcal: 300 }));
    const elsewhere = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 4 }));
    expect(elsewhere.pausesRun).toBeUndefined();
    expect(elsewhere.isError).toBe(false);

    answer = 'unavailable';
    await runner.run(call('mcp_health__log_meal', { meal: 'Reis', kcal: 400 }));
    const nobody = await runner.run(call(CALL_APPROVAL_TOOL_NAME, { call: 6 }));
    expect(nobody.failureCode).toBe('call_approval_unavailable');
  });
});

describe('canonical arguments', () => {
  it('sorts keys at every depth and refuses what is not one object', () => {
    expect(canonicalArguments('{"b":1,"a":{"d":[{"y":1,"x":2}],"c":null}}')).toBe(
      '{"a":{"c":null,"d":[{"x":2,"y":1}]},"b":1}',
    );
    expect(canonicalArguments('[1,2]')).toBeNull();
    expect(canonicalArguments('nicht json')).toBeNull();
    expect(canonicalArguments(JSON.stringify({ text: 'x'.repeat(20_000) }))).toBeNull();
  });
});
