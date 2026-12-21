import { createHash } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import {
  type CallApprovalSubject,
  channelApprovalButtonOptions,
  type PostConversationMessageResponse,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { createPrismaClient, type Prisma, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { AgentProfilesService } from '../agent-profiles/agent-profiles.service';
import { type ChatAnswerPrelude } from '../ai/conversation-prelude';
import { type ConversationsService } from '../ai/conversations.service';
import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import { SettingsService } from '../platform/settings.service';
import { type RealtimeService } from '../realtime/realtime.service';
import { type AnswerPath, type WorkItemActor } from '../work-items/work-item-actor';
import { WorkItemCheckpointsService } from '../work-items/work-item-checkpoints.service';
import { WorkItemQuestionsService } from '../work-items/work-item-questions.service';
import { WorkItemResumeService } from '../work-items/work-item-resume.service';
import { WorkItemsService } from '../work-items/work-items.service';

import { AttentionService } from './attention.service';
import { AttentionCarryOnService } from './attention-carry-on.service';
import { CallApprovalRequestsService } from './call-approval-requests.service';
import { CallApprovalsService } from './call-approvals.service';
import { ChatQuestionAnswersService } from './chat-question-answers.service';

/**
 * Approvals of refused calls, the API's half (issue #427, ADR-141), against
 * the real database: who may answer, that "Ausführen" settles and claims in
 * one statement and hands the call to the worker once, that "Nicht
 * ausführen", an expired approval and a deleted chat run nothing, and that
 * the chat goes on with what happened. The worker is a stand-in on the queue
 * that records what it was asked and settles the call the way
 * `createApprovedCallProcessor` does; its own suite runs the real thing.
 *
 * Issue #441: a Telegram press does not wait for the call, a call that ends
 * after the wait still reaches the chat (once, however many notice its end),
 * and a run of a work item lays its call before the requester, whose
 * decision carries the work on with the outcome.
 */
loadDotEnv();

const correlationId = 'corr-427';

let prisma: PrismaClient;
let attention: AttentionService;
let calls: CallApprovalsService;
let requests: CallApprovalRequestsService;
let workItems: WorkItemsService;
let workspaceId: string;
let ownerId: string;
let otherId: string;
const posted: {
  content: string;
  answer: ChatAnswerPrelude | undefined;
  workItemId: string | undefined;
  untrustedOrigin: UntrustedOrigin | null | undefined;
}[] = [];
const queued: string[] = [];
/** Calls handed over without waiting, as a Telegram press hands them (issue #441). */
const started: { attentionItemId: string; channelUpdateRowId?: string }[] = [];
/** Telegram notices queued to be drawn again (issue #441). */
const notices: { updateRowId: string; attentionItemId: string }[] = [];
/** The conversation is held by a run the person started meanwhile. */
let conversationBusy = false;
let worker: 'executes' | 'times_out' | 'still_running' = 'executes';

const realtime = { emit: async () => undefined } as unknown as RealtimeService;

function person(userId: string): WorkItemActor {
  return { kind: 'human', userId, agentLabel: null };
}

const RESULT = '<<<FREMDINHALT external-mcp>>>eingetragen<<<ENDE FREMDINHALT>>>';

/** Claims a pending call the way the worker does. */
async function claim(attentionItemId: string): Promise<boolean> {
  const claimed = await prisma.$executeRaw`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || '{"callOutcome":"running"}'::jsonb
     WHERE "id" = ${attentionItemId} AND "resolution"->>'callOutcome' = 'pending'`;
  return claimed === 1;
}

/** Records a claimed call's end the way the worker does. */
async function finishRunning(attentionItemId: string, late = false): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || ${JSON.stringify({
         callOutcome: 'executed',
         callResult: RESULT,
         callResultOrigin: 'external-mcp',
         ...(late ? { callLate: true } : {}),
       })}::jsonb
     WHERE "id" = ${attentionItemId} AND "resolution"->>'callOutcome' = 'running'`;
}

/** Settles the call as the worker would: claims `pending`, runs, records. */
const queues = {
  async enqueueAndWait(_queue: string, payload: { attentionItemId: string }) {
    queued.push(payload.attentionItemId);
    if (worker === 'times_out') throw new QueueWaitTimeoutError('approved-call', 1);
    if (!(await claim(payload.attentionItemId))) {
      return { outcome: 'not_started', code: 'not_claimed' };
    }
    if (worker === 'still_running') throw new QueueWaitTimeoutError('approved-call', 1);
    await finishRunning(payload.attentionItemId);
    return { outcome: 'executed', code: null };
  },
  async enqueue(
    _queue: string,
    payload: {
      attentionItemId: string;
      channelUpdateRowId?: string;
      kind?: string;
      updateRowId?: string;
    },
  ): Promise<string> {
    if (payload.kind === 'approval_notice') {
      notices.push({ updateRowId: payload.updateRowId!, attentionItemId: payload.attentionItemId });
      return 'job-2';
    }
    started.push({
      attentionItemId: payload.attentionItemId,
      ...(payload.channelUpdateRowId === undefined
        ? {}
        : { channelUpdateRowId: payload.channelUpdateRowId }),
    });
    return 'job-1';
  },
} as unknown as QueueRegistry;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const access = new WorkspaceAccessService(prisma);
  const logger = createLogger({ name: 'test', level: 'silent' });
  const conversations = {
    create: async (input: { userId: string; request: { workspaceId: string; title?: string } }) => {
      const conversation = await prisma.aiConversation.create({
        data: {
          workspaceId: input.request.workspaceId,
          createdById: input.userId,
          title: input.request.title ?? null,
        },
      });
      return { conversation: { id: conversation.id } };
    },
    postMessage: async (input: {
      conversationId: string;
      userId: string;
      workItemId?: string;
      request: { content: string };
      answer?: ChatAnswerPrelude;
      untrustedOrigin?: UntrustedOrigin | null;
    }): Promise<Pick<PostConversationMessageResponse, 'run'>> => {
      if (conversationBusy) {
        throw new AppError('ai_conversation_locked', 'A run is already in progress');
      }
      posted.push({
        content: input.request.content,
        answer: input.answer,
        workItemId: input.workItemId,
        untrustedOrigin: input.untrustedOrigin,
      });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId,
          createdById: input.userId,
          provider: 'mock',
          model: 'mock/model',
          messages: [],
          conversationId: input.conversationId,
          workItemId: input.workItemId ?? null,
          status: 'PENDING',
        },
      });
      return {
        run: {
          id: run.id,
          status: 'pending',
          model: run.model,
          createdAt: run.createdAt.toISOString(),
        } as PostConversationMessageResponse['run'],
      };
    },
  } as unknown as ConversationsService;
  workItems = new WorkItemsService(
    prisma,
    access,
    realtime,
    conversations,
    new WorkItemCheckpointsService(prisma, access, realtime),
    new AgentProfilesService(prisma, access, {} as OutboxService),
    new SettingsService(prisma, logger, new OutboxService(prisma, logger)),
  );
  const questions = new WorkItemQuestionsService(prisma, workItems);
  const carrying = new AttentionCarryOnService(
    realtime,
    new WorkItemResumeService(prisma, workItems, conversations),
    new ChatQuestionAnswersService(prisma, conversations),
  );
  // The bus is not listened to here (no `onModuleInit`): each test says
  // itself when the end of a call is noticed, the way the bus would.
  calls = new CallApprovalsService(
    prisma,
    queues,
    logger,
    { REDIS_URL: 'redis://127.0.0.1:1' },
    carrying,
    realtime,
  );
  attention = new AttentionService(prisma, access, realtime, workItems, questions, carrying, calls);
  requests = new CallApprovalRequestsService(prisma, questions);

  const suffix = Date.now().toString(36);
  const [owner, other] = await Promise.all(
    ['owner', 'other'].map((name) =>
      prisma.user.create({
        data: { email: `call-api-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  ownerId = owner!.id;
  otherId = other!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Call approvals ${suffix}`,
      slug: `call-approvals-${suffix}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: otherId, role: 'ADMIN' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
});

beforeEach(() => {
  posted.length = 0;
  queued.length = 0;
  started.length = 0;
  notices.length = 0;
  conversationBusy = false;
  worker = 'executes';
});

afterAll(async () => {
  await prisma.attentionItem.deleteMany({ where: { workspaceId } });
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
  await prisma.workItem.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  await prisma.$disconnect();
});

/** An approval of a refused call, as the worker's loop raises it, in a chat of the owner. */
async function presented(
  options: { expiresAt?: Date; args?: string } = {},
): Promise<{ id: string; conversationId: string }> {
  const conversation = await prisma.aiConversation.create({
    data: { workspaceId, createdById: ownerId },
  });
  const run = await prisma.aiRun.create({
    data: {
      workspaceId,
      createdById: ownerId,
      provider: 'mock',
      model: 'mock/model',
      messages: [],
      conversationId: conversation.id,
      status: 'COMPLETED',
    },
  });
  const args = options.args ?? '{"kg":72.4}';
  const hash = createHash('sha256').update(`mcp_health__log_weight\n${args}`).digest('hex');
  const subject: CallApprovalSubject = {
    kind: 'call',
    tool: 'mcp_health__log_weight',
    arguments: args,
    hash,
    call: 2,
    expiresAt: (options.expiresAt ?? new Date(Date.now() + 60 * 60 * 1_000)).toISOString(),
    external: {
      serverId: 'server-1',
      serverName: 'Health-App',
      toolName: 'log_weight',
      toolTitle: null,
      fingerprint: 'fp-log_weight',
    },
  };
  const item = await prisma.attentionItem.create({
    data: {
      workspaceId,
      kind: 'APPROVAL',
      status: 'OPEN',
      title: 'Gesperrten Aufruf freigeben: Health-App: log_weight',
      reason: null,
      urgency: 'NORMAL',
      recipientId: ownerId,
      raisedByKind: 'ASSISTANT',
      raisedById: ownerId,
      system: false,
      aiRunId: run.id,
      options: [
        { id: 'execute', label: null },
        { id: 'skip', label: null },
      ],
      noteMode: 'NONE',
      blocking: true,
      action: 'Genau diesen Aufruf mit genau diesen Werten einmal ausführen.',
      subject: subject as unknown as Prisma.InputJsonValue,
      dedupeKey: `call:${workspaceId}:${ownerId}:${hash}`,
    },
  });
  return { id: item.id, conversationId: conversation.id };
}

function answer(
  id: string,
  optionId: 'execute' | 'skip',
  options: { actor?: WorkItemActor; via?: AnswerPath } = {},
) {
  return attention.resolve({
    attentionItemId: id,
    actor: options.actor ?? person(ownerId),
    via: options.via ?? 'browser',
    request: { optionId },
    correlationId,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'resolved';
}

describe('an approval of a refused call', () => {
  it('shows the call as text, and takes Telegram buttons like any approval', async () => {
    const { id } = await presented({ args: '{"kg":72.4,"note":"<b>99</b>"}' });
    const { attentionItem } = await attention.get({ attentionItemId: id, userId: ownerId });
    expect(attentionItem.call).toMatchObject({
      tool: 'mcp_health__log_weight',
      external: { serverName: 'Health-App', toolName: 'log_weight', toolTitle: null },
      values: [
        { name: 'kg', text: '72.4' },
        { name: 'note', text: '<b>99</b>' },
      ],
      expired: false,
    });
    expect(attentionItem.subject).toBeNull();
    expect(
      channelApprovalButtonOptions({
        status: 'open',
        kind: 'approval',
        action: attentionItem.action,
        subjectKind: 'call',
        workflow: false,
        options: attentionItem.options,
        noteMode: 'none',
      }).map((option) => option.id),
    ).toEqual(['execute', 'skip']);
  });

  it('runs the call once after "Ausführen" and carries the chat on with what happened', async () => {
    const { id } = await presented();
    const { attentionItem } = await answer(id, 'execute');
    expect(attentionItem.status).toBe('resolved');
    expect(attentionItem.resolution).toMatchObject({
      optionId: 'execute',
      callOutcome: 'executed',
    });
    // The answer the tool gave is the chat's, never the reader's.
    expect(attentionItem.resolution).not.toHaveProperty('callResult');
    expect(queued).toEqual([id]);

    expect(posted).toHaveLength(1);
    expect(posted[0]!.content).toBe('Ausführen.');
    expect(posted[0]!.answer?.prelude).toContain(
      'Freigabe des gesperrten Aufrufs mcp_health__log_weight: ausgeführt',
    );
    expect(posted[0]!.answer?.results).toEqual([
      {
        content: expect.stringContaining('FREMDINHALT') as string,
        untrustedOrigin: 'external-mcp',
      },
    ]);

    // A second answer, from the card or a button: settled, nothing runs again.
    expect(await codeOf(answer(id, 'execute'))).toBe('attention_item_settled');
    expect(queued).toEqual([id]);
  });

  it('runs nothing after "Nicht ausführen", and tells the chat', async () => {
    const { id } = await presented();
    await answer(id, 'skip');
    expect(queued).toEqual([]);
    expect(posted[0]!.content).toBe('Nicht ausführen.');
    expect(posted[0]!.answer?.prelude).toContain('nicht ausgeführt, die Person hat ihn abgelehnt');
    expect(posted[0]!.answer?.results).toEqual([]);
  });

  it('runs nothing once its day is over', async () => {
    const { id } = await presented({ expiresAt: new Date(Date.now() - 1_000) });
    const { attentionItem } = await answer(id, 'execute');
    expect(attentionItem.status).toBe('obsolete');
    expect(attentionItem.resolution?.reason).toBe('expired');
    expect(queued).toEqual([]);
  });

  it('runs nothing once its chat is deleted', async () => {
    const { id, conversationId } = await presented();
    await prisma.aiConversation.delete({ where: { id: conversationId } });
    const { attentionItem } = await answer(id, 'execute');
    expect(attentionItem.status).toBe('obsolete');
    expect(attentionItem.resolution?.reason).toBe('conversation_deleted');
    expect(queued).toEqual([]);
  });

  it('takes the call back when the worker never got to it in time', async () => {
    worker = 'times_out';
    const { id } = await presented();
    const { attentionItem } = await answer(id, 'execute');
    expect(attentionItem.resolution).toMatchObject({ callOutcome: 'not_started' });
    expect(posted[0]!.answer?.prelude).toContain('nicht ausgeführt');
  });

  it('is answered by a person only: a run, an agent and a bearer token get nothing', async () => {
    const { id } = await presented();
    const assistant: WorkItemActor = {
      kind: 'assistant',
      userId: ownerId,
      agentLabel: null,
      runId: 'run-x',
    };
    expect(await codeOf(answer(id, 'execute', { actor: assistant, via: 'credential' }))).toBe(
      'attention_human_only',
    );
    expect(
      await codeOf(
        answer(id, 'execute', {
          actor: { kind: 'agent', userId: ownerId, agentLabel: 'claude-code' },
          via: 'credential',
        }),
      ),
    ).toBe('attention_human_only');
    // The person's own token without the browser, a button or a signature.
    expect(await codeOf(answer(id, 'execute', { via: 'credential' }))).toBe('attention_human_only');
    expect(queued).toEqual([]);
  });

  it('is the person chatting’s alone, whatever the other one’s role', async () => {
    const { id } = await presented({ args: '{"kg":60}' });
    expect(await codeOf(answer(id, 'execute', { actor: person(otherId) }))).toMatch(
      /not_found|forbidden/,
    );
    expect(queued).toEqual([]);
  });

  it('runs on a Telegram button, and is no decision for the app, which shows no values', async () => {
    const pressed = await presented({ args: '{"kg":71}' });
    const { attentionItem } = await answer(pressed.id, 'execute', { via: 'approval_button' });
    // Handed over, not waited for (issue #441).
    expect(attentionItem.resolution?.callOutcome).toBe('pending');
    expect(started.map((entry) => entry.attentionItemId)).toEqual([pressed.id]);
    expect(queued).toEqual([]);

    started.length = 0;
    const signed = await presented({ args: '{"kg":70}' });
    expect(await codeOf(answer(signed.id, 'execute', { via: 'app_signature' }))).toBe(
      'app_decision_call_in_browser',
    );
    expect(queued).toEqual([]);
    const { attentionItem: still } = await attention.get({
      attentionItemId: signed.id,
      userId: ownerId,
    });
    expect(still.status).toBe('open');
  });
});

describe('an approved call nobody waits for (issue #441)', () => {
  it('answers a Telegram press at once and carries the chat on when the call ends', async () => {
    const { id } = await presented({ args: '{"kg":69}' });
    const startedAt = Date.now();
    const { attentionItem } = await attention.resolve({
      attentionItemId: id,
      actor: person(ownerId),
      via: 'approval_button',
      request: { optionId: 'execute' },
      correlationId,
      channelUpdateRowId: 'update-row-1',
    });
    // Nothing waited: the answer came back with the call still pending.
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(attentionItem.resolution?.callOutcome).toBe('pending');
    expect(started).toEqual([{ attentionItemId: id, channelUpdateRowId: 'update-row-1' }]);
    // The chat waits for the call, not for the answer.
    expect(posted).toEqual([]);

    // The worker runs it and announces the end; the bus and the sweep both notice.
    expect(await claim(id)).toBe(true);
    await finishRunning(id);
    await Promise.all([calls.afterCallEndedQuietly(id, 'bus'), calls.sweep({ workspaceId })]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.content).toBe('Ausführen.');
    expect(posted[0]!.answer?.prelude).toContain('mcp_health__log_weight: ausgeführt');
    expect(posted[0]!.answer?.results?.[0]?.untrustedOrigin).toBe('external-mcp');

    // Noticed once more: nothing is posted twice.
    await calls.afterCallEndedQuietly(id, 'again');
    expect(posted).toHaveLength(1);
  });

  it('carries a result that came after the wait into the chat, saying so, once', async () => {
    worker = 'still_running';
    const { id } = await presented({ args: '{"kg":68}' });
    const { attentionItem } = await answer(id, 'execute');
    expect(attentionItem.resolution?.callOutcome).toBe('running');
    // Not "still running" into the chat: the chat waits for the result.
    expect(posted).toEqual([]);

    await finishRunning(id, true);
    await Promise.all([
      calls.afterCallEndedQuietly(id, 'bus'),
      calls.afterCallEndedQuietly(id, 'bus-again'),
      calls.sweep({ workspaceId }),
    ]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.answer?.prelude).toContain('ausgeführt');
    expect(posted[0]!.answer?.prelude).toContain('kam erst nach der Wartezeit');
    expect(posted[0]!.answer?.results?.[0]?.content).toContain('eingetragen');
    const settled = await prisma.attentionItem.findUniqueOrThrow({ where: { id } });
    expect(settled.resolution).toMatchObject({ callLate: true });
    expect((settled.resolution as Record<string, unknown>).resumedRunId).toEqual(
      expect.any(String),
    );
  });

  it('holds the outcome while the person’s next run holds the chat, and brings it in after', async () => {
    const { id } = await presented({ args: '{"kg":63}' });
    await answer(id, 'execute', { via: 'approval_button' });
    expect(await claim(id)).toBe(true);
    await finishRunning(id);
    // The person wrote on in Telegram; that run still holds the chat.
    conversationBusy = true;
    await calls.afterCallEndedQuietly(id, 'bus');
    const held = await prisma.attentionItem.findUniqueOrThrow({ where: { id } });
    expect(held.resolution).not.toHaveProperty('resumeError');
    expect(posted).toEqual([]);
    // That run ended: the sweep brings the outcome in.
    conversationBusy = false;
    await calls.sweep({ workspaceId });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.answer?.prelude).toContain('ausgeführt');
  });

  it('gives up on a call nobody took in time, and on one that never came back', async () => {
    const waiting = await presented({ args: '{"kg":67}' });
    await attention.resolve({
      attentionItemId: waiting.id,
      actor: person(ownerId),
      via: 'approval_button',
      request: { optionId: 'execute' },
      correlationId,
      channelUpdateRowId: 'update-row-2',
    });
    const running = await presented({ args: '{"kg":66}' });
    await answer(running.id, 'execute', { via: 'approval_button' });
    expect(await claim(running.id)).toBe(true);
    // The worker never came for the first and never came back from the second.
    await prisma.attentionItem.update({
      where: { id: waiting.id },
      data: { settledAt: new Date(Date.now() - 3 * 60_000) },
    });
    await prisma.attentionItem.update({
      where: { id: running.id },
      data: { settledAt: new Date(Date.now() - 31 * 60_000) },
    });
    await calls.sweep({ workspaceId });
    const [first, second] = await Promise.all(
      [waiting.id, running.id].map((id) =>
        prisma.attentionItem.findUniqueOrThrow({ where: { id } }),
      ),
    );
    expect(first!.resolution).toMatchObject({ callOutcome: 'not_started' });
    expect(second!.resolution).toMatchObject({ callOutcome: 'lost' });
    // The press's notice no longer says "läuft".
    expect(notices).toEqual([{ updateRowId: 'update-row-2', attentionItemId: waiting.id }]);
    const preludes = posted.map((entry) => entry.answer?.prelude ?? '');
    expect(preludes).toHaveLength(2);
    expect(preludes).toEqual(
      expect.arrayContaining([
        expect.stringContaining('nicht ausgeführt, er kam nicht rechtzeitig'),
        expect.stringContaining('nicht zurückgemeldet'),
      ]),
    );
  });
});

describe('a refused call on a work item (issue #441)', () => {
  /** A work item the owner asked for, and a run of the assistant on it in its own conversation. */
  async function workRun(options: { by?: string; evalAttempt?: boolean } = {}) {
    const { workItem } = await workItems.create({
      workspaceId,
      actor: person(ownerId),
      request: {
        title: 'Gewicht eintragen',
        goal: 'Trag das Gewicht ein.',
        assignee: { kind: 'assistant' },
      },
      correlationId,
    });
    await prisma.workItem.update({ where: { id: workItem.id }, data: { status: 'WORKING' } });
    const by = options.by ?? ownerId;
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: by },
    });
    // A plain id on the run, no relation (ADR-074): enough to make it a replay.
    const evalAttemptId = options.evalAttempt === true ? 'eval-attempt-441' : null;
    const run = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: by,
        provider: 'mock',
        model: 'mock/model',
        messages: [],
        conversationId: conversation.id,
        workItemId: workItem.id,
        evalAttemptId,
        status: 'RUNNING',
      },
    });
    return { workItemId: workItem.id, runId: run.id };
  }

  const frozen = {
    call: 3,
    tool: 'mcp_health__log_weight',
    arguments: '{"kg":65}',
    external: {
      serverId: 'server-1',
      serverName: 'Health-App',
      toolName: 'log_weight',
      toolTitle: null,
      fingerprint: 'fp-log_weight',
    },
  };

  it('goes to the requester, holds the work, and carries it on with the outcome', async () => {
    const { workItemId, runId } = await workRun();
    const raised = await requests.raise({ runId, userId: ownerId, request: frozen, correlationId });
    expect(raised.outcome).toBe('raised');
    const item = await prisma.attentionItem.findUniqueOrThrow({
      where: { id: raised.attentionItemId! },
    });
    expect(item).toMatchObject({
      workItemId,
      aiRunId: runId,
      recipientId: ownerId,
      kind: 'APPROVAL',
      blocking: true,
    });
    expect((item.subject as { kind: string }).kind).toBe('call');
    const waiting = await prisma.workItem.findUniqueOrThrow({ where: { id: workItemId } });
    expect(waiting.status).toBe('WAITING_FOR_HUMAN');

    // The same call again: it waits already, on this work.
    expect(
      (await requests.raise({ runId, userId: ownerId, request: frozen, correlationId })).outcome,
    ).toBe('open_here');

    // Somebody else who manages the work cannot decide it.
    expect(await codeOf(answer(item.id, 'execute', { actor: person(otherId) }))).toBe('forbidden');
    expect(queued).toEqual([]);

    const { attentionItem } = await answer(item.id, 'execute');
    expect(attentionItem.resolution).toMatchObject({
      optionId: 'execute',
      callOutcome: 'executed',
    });
    expect(queued).toEqual([item.id]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.workItemId).toBe(workItemId);
    expect(posted[0]!.content).toContain(
      'Freigabe des gesperrten Aufrufs mcp_health__log_weight: ausgeführt',
    );
    expect(posted[0]!.content).toContain('eingetragen');
    // The call's answer is as foreign as when the tool returned it.
    expect(posted[0]!.untrustedOrigin).toBe('external-mcp');
    const resumed = await prisma.workItem.findUniqueOrThrow({ where: { id: workItemId } });
    expect(resumed.status).toBe('WORKING');
  });

  it('carries the work on from Telegram only once the call has ended', async () => {
    const { workItemId, runId } = await workRun();
    const raised = await requests.raise({
      runId,
      userId: ownerId,
      request: { ...frozen, arguments: '{"kg":64}' },
      correlationId,
    });
    const id = raised.attentionItemId!;
    await answer(id, 'execute', { via: 'approval_button' });
    expect(started.map((entry) => entry.attentionItemId)).toEqual([id]);
    expect(posted).toEqual([]);
    // Approved and on its way: laid before the person again, it could run twice.
    expect(
      (
        await requests.raise({
          runId,
          userId: ownerId,
          request: { ...frozen, arguments: '{"kg":64}' },
          correlationId,
        })
      ).outcome,
    ).toBe('on_its_way');

    expect(await claim(id)).toBe(true);
    await finishRunning(id);
    await calls.afterCallEndedQuietly(id, 'bus');
    expect(posted).toHaveLength(1);
    expect(posted[0]!.workItemId).toBe(workItemId);
    expect(posted[0]!.content).toContain('ausgeführt');
  });

  it('is laid before nobody when the run acts for another person, or is an eval', async () => {
    const other = await workRun({ by: otherId });
    expect(
      (
        await requests.raise({
          runId: other.runId,
          userId: otherId,
          request: frozen,
          correlationId,
        })
      ).outcome,
    ).toBe('unavailable');
    const replay = await workRun({ evalAttempt: true });
    expect(
      (
        await requests.raise({
          runId: replay.runId,
          userId: ownerId,
          request: frozen,
          correlationId,
        })
      ).outcome,
    ).toBe('unavailable');
    // A token for one person never raises for another's run.
    const mine = await workRun();
    expect(
      (await requests.raise({ runId: mine.runId, userId: otherId, request: frozen, correlationId }))
        .outcome,
    ).toBe('unavailable');
  });

  it('refuses arguments that are not the frozen canonical form', async () => {
    const { runId } = await workRun();
    expect(
      await codeOf(
        requests.raise({
          runId,
          userId: ownerId,
          request: { ...frozen, arguments: '{ "kg": 65 }' },
          correlationId,
        }),
      ),
    ).toBe('validation_failed');
  });
});
