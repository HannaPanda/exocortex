import { createHash } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import {
  type CallApprovalSubject,
  channelApprovalButtonOptions,
  type PostConversationMessageResponse,
} from '@exocortex/contracts';
import { createPrismaClient, type Prisma, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { type ChatAnswerPrelude } from '../ai/conversation-prelude';
import { type ConversationsService } from '../ai/conversations.service';
import { AppError } from '../common/app-error';
import { type RealtimeService } from '../realtime/realtime.service';
import { type AnswerPath, type WorkItemActor } from '../work-items/work-item-actor';
import { type WorkItemQuestionsService } from '../work-items/work-item-questions.service';
import { type WorkItemResumeService } from '../work-items/work-item-resume.service';
import { type WorkItemsService } from '../work-items/work-items.service';

import { AttentionService } from './attention.service';
import { AttentionCarryOnService } from './attention-carry-on.service';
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
 */
loadDotEnv();

const correlationId = 'corr-427';

let prisma: PrismaClient;
let attention: AttentionService;
let workspaceId: string;
let ownerId: string;
let otherId: string;
const posted: { content: string; answer: ChatAnswerPrelude | undefined }[] = [];
const queued: string[] = [];
let worker: 'executes' | 'times_out' = 'executes';

const realtime = { emit: async () => undefined } as unknown as RealtimeService;

function person(userId: string): WorkItemActor {
  return { kind: 'human', userId, agentLabel: null };
}

/** Settles the call as the worker would: claims `pending`, runs, records. */
const queues = {
  async enqueueAndWait(_queue: string, payload: { attentionItemId: string }) {
    queued.push(payload.attentionItemId);
    if (worker === 'times_out') throw new QueueWaitTimeoutError('approved-call', 1);
    const claimed = await prisma.$executeRaw`
      UPDATE "attention_item"
         SET "resolution" = "resolution" || ${JSON.stringify({
           callOutcome: 'executed',
           callResult: '<<<FREMDINHALT external-mcp>>>eingetragen<<<ENDE FREMDINHALT>>>',
           callResultOrigin: 'external-mcp',
         })}::jsonb
       WHERE "id" = ${payload.attentionItemId} AND "resolution"->>'callOutcome' = 'pending'`;
    return claimed === 1
      ? { outcome: 'executed', code: null }
      : { outcome: 'not_started', code: 'not_claimed' };
  },
} as unknown as QueueRegistry;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const access = new WorkspaceAccessService(prisma);
  const conversations = {
    postMessage: async (input: {
      conversationId: string;
      userId: string;
      request: { content: string };
      answer?: ChatAnswerPrelude;
    }): Promise<Pick<PostConversationMessageResponse, 'run'>> => {
      posted.push({ content: input.request.content, answer: input.answer });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId,
          createdById: input.userId,
          provider: 'mock',
          model: 'mock/model',
          messages: [],
          conversationId: input.conversationId,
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
  attention = new AttentionService(
    prisma,
    access,
    realtime,
    {} as WorkItemsService,
    {} as WorkItemQuestionsService,
    new AttentionCarryOnService(
      realtime,
      {} as WorkItemResumeService,
      new ChatQuestionAnswersService(prisma, conversations),
    ),
    new CallApprovalsService(prisma, queues, createLogger({ name: 'test', level: 'silent' })),
  );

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
  worker = 'executes';
});

afterAll(async () => {
  await prisma.attentionItem.deleteMany({ where: { workspaceId } });
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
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
    expect(attentionItem.resolution?.callOutcome).toBe('executed');
    expect(queued).toEqual([pressed.id]);

    queued.length = 0;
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
