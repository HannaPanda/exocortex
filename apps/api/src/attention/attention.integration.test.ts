import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { type PostConversationMessageResponse } from '@exocortex/contracts';
import {
  attentionDedupeKeys,
  createPrismaClient,
  type PrismaClient,
  raiseAttentionItems,
} from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AgentProfilesService } from '../agent-profiles/agent-profiles.service';
import { type ConversationsService } from '../ai/conversations.service';
import { AppError } from '../common/app-error';
import { runWithRequestContext } from '../common/correlation';
import { OutboxService } from '../common/outbox.service';
import { SettingsService } from '../platform/settings.service';
import { type RealtimeService } from '../realtime/realtime.service';
import { type WorkItemActor } from '../work-items/work-item-actor';
import { WorkItemCheckpointsService } from '../work-items/work-item-checkpoints.service';
import { WorkItemQuestionsService } from '../work-items/work-item-questions.service';
import { WorkItemResumeService } from '../work-items/work-item-resume.service';
import { WorkItemsService } from '../work-items/work-items.service';

import { AttentionService } from './attention.service';
import { AttentionCarryOnService } from './attention-carry-on.service';
import { supersedeChatQuestions } from './attention-sync';
import { type CallApprovalsService } from './call-approvals.service';
import { ChatQuestionAnswersService } from './chat-question-answers.service';

/**
 * Attention items against the real database (issue #139, ADR-067).
 *
 * What is proven: a waiting state raises exactly one item and leaving it
 * settles that item; an answer from the inbox is the work item change it
 * stands for, in one transaction with the history line; a question an agent
 * asks is the waiting state's item rather than a second one; closing or
 * deleting the work settles everything; the list shows a person only what is
 * theirs to act on.
 */
loadDotEnv();

const correlationId = 'test-correlation';

let prisma: PrismaClient;
let workItems: WorkItemsService;
let attention: AttentionService;
let workspaceId: string;
let ownerId: string;
let guestId: string;
let strangerId: string;
const emitted: { type: string; payload: unknown }[] = [];

const realtime = {
  emit: async (type: string, _workspaceId: string, _correlationId: string, payload: unknown) => {
    emitted.push({ type, payload });
  },
} as unknown as RealtimeService;

function human(userId: string): WorkItemActor {
  return { kind: 'human', userId, agentLabel: null };
}
function agent(userId: string): WorkItemActor {
  return { kind: 'agent', userId, agentLabel: 'claude-code' };
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const access = new WorkspaceAccessService(prisma);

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
    }): Promise<Pick<PostConversationMessageResponse, 'run'>> => {
      const run = await prisma.aiRun.create({
        data: {
          workspaceId,
          createdById: input.userId,
          provider: 'mock',
          model: 'mock/model',
          messages: [{ role: 'user', content: input.request.content }],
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
    new SettingsService(
      prisma,
      createLogger({ name: 'test', level: 'silent' }),
      new OutboxService(prisma, createLogger({ name: 'test', level: 'silent' })),
    ),
  );
  attention = new AttentionService(
    prisma,
    access,
    realtime,
    workItems,
    new WorkItemQuestionsService(prisma, workItems),
    new AttentionCarryOnService(
      realtime,
      new WorkItemResumeService(prisma, workItems, conversations),
      new ChatQuestionAnswersService(prisma, conversations),
    ),
    {} as CallApprovalsService,
  );

  const suffix = Date.now().toString(36);
  const owner = await prisma.user.create({
    data: { email: `att-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
  });
  ownerId = owner.id;
  const guest = await prisma.user.create({
    data: { email: `att-guest-${suffix}@exocortex.test`, name: 'Guest', emailVerified: true },
  });
  guestId = guest.id;
  const stranger = await prisma.user.create({
    data: { email: `att-out-${suffix}@exocortex.test`, name: 'Stranger', emailVerified: true },
  });
  strangerId = stranger.id;

  const workspace = await prisma.workspace.create({
    data: {
      name: `Attention ${suffix}`,
      slug: `attention-${suffix}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: guestId, role: 'GUEST' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
});

afterAll(async () => {
  await prisma.attentionItem.deleteMany({ where: { workspaceId } });
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
  await prisma.workItem.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, guestId, strangerId] } } });
  await prisma.$disconnect();
});

async function createItem(title: string) {
  const response = await workItems.create({
    workspaceId,
    actor: human(ownerId),
    request: { title, goal: `Ziel von ${title}`, assignee: { kind: 'assistant' } },
    correlationId,
  });
  return response.workItem;
}

async function setStatus(
  workItemId: string,
  status: 'review' | 'blocked' | 'waiting_for_human' | 'working' | 'cancelled',
  reason?: string,
) {
  return workItems.update({
    workItemId,
    actor: agent(ownerId),
    request: { status, ...(reason === undefined ? {} : { statusReason: reason }) },
    correlationId,
  });
}

async function openFor(workItemId: string) {
  const list = await attention.list({
    userId: ownerId,
    query: { scope: 'for_me', status: 'open', workItemId, limit: 100 },
  });
  return list.attentionItems;
}

describe('AttentionService', () => {
  it('raises one review item when work enters review, and accepting it closes the work', async () => {
    const item = await createItem('Bericht');
    await setStatus(item.id, 'review', 'Bitte gegenlesen');

    const open = await openFor(item.id);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      kind: 'review',
      system: true,
      reason: 'Bitte gegenlesen',
      recipientId: ownerId,
      raisedBy: { kind: 'agent', userId: ownerId },
      options: [
        { id: 'accept', label: null },
        { id: 'return', label: null },
      ],
    });
    expect(emitted.some((event) => event.type === 'attention.changed')).toBe(true);

    const resolved = await attention.resolve({
      attentionItemId: open[0]!.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'accept' },
      correlationId,
    });
    expect(resolved.attentionItem).toMatchObject({
      status: 'resolved',
      settledBy: { kind: 'human', userId: ownerId },
      resolution: { optionId: 'accept', workItemStatus: 'done' },
    });

    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('done');
    expect(after.workItem.events.map((event) => event.kind)).toContain('attention_resolved');
    expect(await openFor(item.id)).toHaveLength(0);
  });

  it('sends a review back with the note as the reason', async () => {
    const item = await createItem('Entwurf');
    await setStatus(item.id, 'review');
    const [review] = await openFor(item.id);

    await attention.resolve({
      attentionItemId: review!.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'return', note: 'Quellen fehlen' },
      correlationId,
    });
    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('working');
    expect(after.workItem.statusReason).toBe('Quellen fehlen');
    const answer = after.workItem.events.find((event) => event.kind === 'attention_resolved');
    expect(answer?.note).toBe('Quellen fehlen');
  });

  it('never raises two items for one waiting state, and a new visit raises a new one', async () => {
    const item = await createItem('Hin und her');
    await setStatus(item.id, 'blocked', 'Zugang fehlt');
    await setStatus(item.id, 'blocked', 'Zugang fehlt noch immer');
    expect(await openFor(item.id)).toHaveLength(1);

    await setStatus(item.id, 'working');
    expect(await openFor(item.id)).toHaveLength(0);
    await setStatus(item.id, 'blocked');
    expect(await openFor(item.id)).toHaveLength(1);

    const all = await attention.list({
      userId: ownerId,
      query: { scope: 'for_me', status: 'all', workItemId: item.id, limit: 100 },
    });
    expect(all.attentionItems.map((entry) => entry.status).toSorted()).toEqual([
      'open',
      'resolved',
    ]);
  });

  it('turns an agent question into the waiting state, and the answer back into the queue', async () => {
    const item = await createItem('Verbindung');
    const asked = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: {
        kind: 'decision',
        title: 'MCP-Verbindung global oder pro Arbeitsbereich?',
        workItemId: item.id,
        options: [
          { id: 'global', label: 'Global' },
          { id: 'workspace', label: 'Arbeitsbereich' },
        ],
        key: 'mcp-scope',
      },
      correlationId,
    });
    expect(asked.attentionItem).toMatchObject({
      kind: 'decision',
      system: false,
      recipientId: ownerId,
      noteMode: 'optional',
    });

    const waiting = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(waiting.workItem.status).toBe('waiting_for_human');
    // The question is the waiting state's item: no generic one beside it.
    expect(await openFor(item.id)).toHaveLength(1);

    // Asking the same key again answers with the open item.
    const again = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: {
        kind: 'decision',
        title: 'Nochmal',
        workItemId: item.id,
        options: [{ id: 'global', label: 'Global' }],
        key: 'mcp-scope',
      },
      correlationId,
    });
    expect(again.attentionItem.id).toBe(asked.attentionItem.id);

    await expect(
      attention.resolve({
        attentionItemId: asked.attentionItem.id,
        actor: human(ownerId),
        via: 'browser',
        request: { optionId: 'elsewhere' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_option_invalid' });

    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'workspace', note: 'Nur für diesen Bereich' },
      correlationId,
    });
    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('queued');
    const answer = after.workItem.events.find((event) => event.kind === 'attention_resolved');
    expect(answer).toMatchObject({
      note: 'Nur für diesen Bereich',
      data: { attentionItemId: asked.attentionItem.id, optionId: 'workspace' },
    });

    await expect(
      attention.resolve({
        attentionItemId: asked.attentionItem.id,
        actor: human(ownerId),
        via: 'browser',
        request: { optionId: 'global' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_item_settled' });
  });

  it('asks for words when the work waits on a person without a question', async () => {
    const item = await createItem('Frage');
    await setStatus(item.id, 'waiting_for_human', 'Welcher Zeitraum?');
    const [asked] = await openFor(item.id);
    expect(asked).toMatchObject({ kind: 'information', noteMode: 'required' });

    await expect(
      attention.resolve({
        attentionItemId: asked!.id,
        actor: human(ownerId),
        via: 'browser',
        request: { optionId: 'answer' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_note_required' });

    await attention.resolve({
      attentionItemId: asked!.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'answer', note: 'Das letzte Quartal' },
      correlationId,
    });
    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('queued');
  });

  it('makes everything obsolete when the work is cancelled or deleted', async () => {
    const cancelled = await createItem('Abgesagt');
    await setStatus(cancelled.id, 'review');
    const [review] = await openFor(cancelled.id);
    await setStatus(cancelled.id, 'cancelled');
    const settled = await attention.get({ attentionItemId: review!.id, userId: ownerId });
    expect(settled.attentionItem).toMatchObject({
      status: 'obsolete',
      resolution: { reason: 'work_item_cancelled' },
    });

    const deleted = await createItem('Gelöscht');
    await setStatus(deleted.id, 'blocked');
    const [blocked] = await openFor(deleted.id);
    await workItems.remove({ workItemId: deleted.id, userId: ownerId, correlationId });
    const gone = await attention.get({ attentionItemId: blocked!.id, userId: ownerId });
    expect(gone.attentionItem).toMatchObject({
      status: 'obsolete',
      workItem: null,
      resolution: { reason: 'work_item_deleted' },
    });
  });

  it('retries a failed run from the inbox, which settles the failure with the new run', async () => {
    const item = await createItem('Lauf');
    const failed = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        provider: 'mock',
        model: 'mock/model',
        messages: [],
        workItemId: item.id,
        status: 'FAILED',
        errorCode: 'ai_timeout',
        finishedAt: new Date(),
      },
    });
    const [raisedId] = await raiseAttentionItems(prisma, [
      {
        workspaceId,
        kind: 'RUN_FAILED',
        title: item.title,
        reason: 'ai_timeout',
        recipientId: ownerId,
        raisedByKind: 'ASSISTANT',
        raisedById: ownerId,
        system: true,
        workItemId: item.id,
        aiRunId: failed.id,
        options: [
          { id: 'retry', label: null },
          { id: 'give_up', label: null },
        ],
        dedupeKey: attentionDedupeKeys.runFailed(failed.id),
      },
    ]);

    const resolved = await attention.resolve({
      attentionItemId: raisedId!,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'retry' },
      correlationId,
    });
    expect(resolved.attentionItem.status).toBe('resolved');
    expect(resolved.attentionItem.resolution?.optionId).toBe('retry');
    expect(resolved.attentionItem.resolution?.runId).toBeDefined();
    expect(resolved.attentionItem.resolution?.runId).not.toBe(failed.id);
  });

  it('shows a person only what is theirs to act on', async () => {
    const unaddressed = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: { kind: 'information', title: 'Wer kennt das Passwort?', recipientId: null },
      correlationId,
    });
    expect(unaddressed.attentionItem.noteMode).toBe('required');

    const mine = await attention.list({
      userId: ownerId,
      query: { scope: 'for_me', status: 'open', limit: 100 },
    });
    expect(mine.attentionItems.map((entry) => entry.id)).toContain(unaddressed.attentionItem.id);
    expect(mine.openCounts.information).toBeGreaterThan(0);

    // A guest does not manage work, so an item for nobody in particular is not theirs.
    const guests = await attention.list({
      userId: guestId,
      query: { scope: 'for_me', status: 'open', limit: 100 },
    });
    expect(guests.attentionItems).toHaveLength(0);

    const strangers = await attention.list({
      userId: strangerId,
      query: { scope: 'all', status: 'all', limit: 100 },
    });
    expect(strangers.attentionItems).toHaveLength(0);
    await expect(
      attention.get({ attentionItemId: unaddressed.attentionItem.id, userId: strangerId }),
    ).rejects.toBeInstanceOf(AppError);

    const raised = await attention.list({
      userId: ownerId,
      query: { scope: 'raised_by_me', status: 'open', limit: 100 },
    });
    expect(raised.attentionItems.map((entry) => entry.id)).toContain(unaddressed.attentionItem.id);
  });

  it('lets only the asker withdraw a question, and never a system item', async () => {
    const asked = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: {
        kind: 'approval',
        title: 'Darf ich aufräumen?',
        options: [{ id: 'yes', label: 'Ja' }],
      },
      correlationId,
    });
    await expect(
      attention.withdraw({
        attentionItemId: asked.attentionItem.id,
        actor: human(guestId),
        request: {},
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);

    const withdrawn = await attention.withdraw({
      attentionItemId: asked.attentionItem.id,
      actor: agent(ownerId),
      request: { reason: 'Hat sich erledigt' },
      correlationId,
    });
    expect(withdrawn.attentionItem).toMatchObject({
      status: 'obsolete',
      resolution: { reason: 'withdrawn', note: 'Hat sich erledigt' },
    });

    const item = await createItem('System');
    await setStatus(item.id, 'review');
    const [review] = await openFor(item.id);
    await expect(
      attention.withdraw({
        attentionItemId: review!.id,
        actor: agent(ownerId),
        request: {},
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});

/**
 * Approvals a workflow asks (issue #163): raised by the worker with the
 * attempt that asked, answered here only by a person, and the answer handed
 * to whoever continues the run.
 */
describe('AttentionService workflow approvals', () => {
  async function workflowApproval(title: string, recipientId: string | null = null) {
    return prisma.attentionItem.create({
      data: {
        workspaceId,
        kind: 'APPROVAL',
        title,
        reason: 'Soll der Workflow weitermachen?',
        recipientId,
        raisedByKind: 'HUMAN',
        raisedById: ownerId,
        system: true,
        options: [
          { id: 'approve', label: null },
          { id: 'reject', label: null },
        ],
        noteMode: 'OPTIONAL',
        // No attempt behind it here: the item outlives its workflow.
        workflowExecutionId: `exec-${title}-${Date.now().toString(36)}`,
      },
    });
  }

  it('lets only a person answer, and tells the workflow wake after the answer', async () => {
    const answered: string[] = [];
    attention.onWorkflowAnswer(async (id) => {
      answered.push(id);
    });
    const item = await workflowApproval('Freigabe A');

    const listed = await attention.get({ attentionItemId: item.id, userId: ownerId });
    expect(listed.attentionItem).toMatchObject({
      system: true,
      workflow: { workflowId: null, workflowName: null, runId: null, nodeId: null },
    });

    for (const actor of [agent(ownerId), { ...human(ownerId), kind: 'assistant' as const }]) {
      await expect(
        attention.resolve({
          attentionItemId: item.id,
          actor,
          via: 'browser',
          request: { optionId: 'approve' },
          correlationId,
        }),
      ).rejects.toMatchObject({ code: 'attention_human_only' });
    }
    await expect(
      attention.resolve({
        attentionItemId: item.id,
        actor: human(guestId),
        via: 'browser',
        request: { optionId: 'approve' },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    await expect(
      attention.withdraw({
        attentionItemId: item.id,
        actor: human(ownerId),
        request: {},
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(answered).toEqual([]);

    const resolved = await attention.resolve({
      attentionItemId: item.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'reject', note: 'Noch nicht' },
      correlationId,
    });
    expect(resolved.attentionItem).toMatchObject({
      status: 'resolved',
      resolution: { optionId: 'reject', note: 'Noch nicht' },
    });
    expect(answered).toEqual([item.id]);

    // The answer moves once: a second one is refused, and nobody is told twice.
    await expect(
      attention.resolve({
        attentionItemId: item.id,
        actor: human(ownerId),
        via: 'browser',
        request: { optionId: 'approve' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_item_settled' });
    expect(answered).toEqual([item.id]);
  });

  it('lets the named person answer even without managing work', async () => {
    const item = await workflowApproval('Freigabe B', guestId);
    const resolved = await attention.resolve({
      attentionItemId: item.id,
      actor: human(guestId),
      via: 'browser',
      request: { optionId: 'approve' },
      correlationId,
    });
    expect(resolved.attentionItem.status).toBe('resolved');
  });
});

/**
 * Human checkpoints (issue #140, ADR-068): a question that stops nothing, an
 * approval bound to the pages it is about, a review asked for, and the run
 * that asked, taken from the actor and never from the request.
 */
describe('AttentionService checkpoints', () => {
  async function pageWithContent(title: string) {
    return prisma.document.create({
      data: {
        workspaceId,
        title,
        orderKey: 'a0',
        createdById: ownerId,
        updatedById: ownerId,
        content: { create: { yjsState: Buffer.from([0, 0]) } },
      },
      select: { id: true, content: { select: { yjsUpdatedAt: true } } },
    });
  }

  it('lets a non-blocking question stand beside the work without stopping it', async () => {
    const item = await createItem('Nebenfrage');
    await setStatus(item.id, 'working');
    const asked = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: {
        kind: 'information',
        title: 'Welche Schreibweise bevorzugst du?',
        workItemId: item.id,
        blocking: false,
      },
      correlationId,
    });
    expect(asked.attentionItem.blocking).toBe(false);
    expect((await workItems.get({ workItemId: item.id, userId: ownerId })).workItem.status).toBe(
      'working',
    );

    const blocking = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: { kind: 'information', title: 'Wohin soll das?', workItemId: item.id },
      correlationId,
    });
    expect(blocking.attentionItem.blocking).toBe(true);
    expect((await workItems.get({ workItemId: item.id, userId: ownerId })).workItem.status).toBe(
      'waiting_for_human',
    );
    // Only the question the work waits on records where it stands (issue #142).
    const recorded = await prisma.workItemCheckpoint.findMany({
      where: { workItemId: item.id },
      select: { trigger: true, system: true, pendingAttentionIds: true },
    });
    expect(recorded).toEqual([
      {
        trigger: 'WAITING_FOR_HUMAN',
        system: true,
        pendingAttentionIds: expect.arrayContaining([blocking.attentionItem.id]),
      },
    ]);

    await attention.resolve({
      attentionItemId: blocking.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'In den Eingang' },
      correlationId,
    });
    expect((await workItems.get({ workItemId: item.id, userId: ownerId })).workItem.status).toBe(
      'queued',
    );
    // The question that stopped nothing is still there to be answered.
    const still = await attention.get({ attentionItemId: asked.attentionItem.id, userId: ownerId });
    expect(still.attentionItem.status).toBe('open');
  });

  it('never lets a question about no work item block', async () => {
    const asked = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: { kind: 'information', title: 'Allgemeine Frage', blocking: true },
      correlationId,
    });
    expect(asked.attentionItem.blocking).toBe(false);
  });

  it('binds an approval to the page revision and voids it when the page moves', async () => {
    const page = await pageWithContent('Freigabeseite');
    const item = await createItem('Aufräumen');
    const asked = await attention.request({
      workspaceId,
      actor: agent(ownerId),
      request: {
        kind: 'approval',
        title: 'Darf ich den Abschnitt löschen?',
        action: 'Abschnitt „Alt“ auf der Freigabeseite löschen',
        options: [
          { id: 'yes', label: 'Ja' },
          { id: 'no', label: 'Nein' },
        ],
        workItemId: item.id,
        subjectPages: [{ documentId: page.id }],
      },
      correlationId,
    });
    expect(asked.attentionItem.subject).toEqual([
      {
        documentId: page.id,
        revision: page.content!.yjsUpdatedAt.toISOString(),
        title: 'Freigabeseite',
        changed: false,
      },
    ]);

    await prisma.documentContent.update({
      where: { documentId: page.id },
      data: { yjsUpdatedAt: new Date(Date.now() + 60_000) },
    });
    const listed = await openFor(item.id);
    expect(listed.find((entry) => entry.id === asked.attentionItem.id)?.subject?.[0]?.changed).toBe(
      true,
    );

    const answered = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'yes' },
      correlationId,
    });
    expect(answered.attentionItem).toMatchObject({
      status: 'obsolete',
      resolution: { reason: 'subject_changed' },
    });
    // The work is no longer waiting on an approval that approves nothing.
    expect((await workItems.get({ workItemId: item.id, userId: ownerId })).workItem.status).toBe(
      'queued',
    );
  });

  it('refuses to bind an approval to a revision that is already gone', async () => {
    const page = await pageWithContent('Veraltet');
    await expect(
      attention.request({
        workspaceId,
        actor: agent(ownerId),
        request: {
          kind: 'approval',
          title: 'Darf ich?',
          action: 'Seite umschreiben',
          subjectPages: [{ documentId: page.id, revision: '2020-01-01T00:00:00.000Z' }],
        },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_subject_changed' });
  });

  it('turns a requested review into the review state, carrying the context and the run', async () => {
    const item = await createItem('Prüfen lassen');
    await setStatus(item.id, 'working');
    const run = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        provider: 'mock',
        model: 'mock/model',
        messages: [],
        workItemId: item.id,
        status: 'RUNNING',
      },
    });
    const asked = await attention.request({
      workspaceId,
      actor: { kind: 'assistant', userId: ownerId, agentLabel: null, runId: run.id },
      request: {
        kind: 'review',
        title: 'Bitte den Entwurf prüfen',
        context: 'Drei Abschnitte sind neu.',
        workState: 'Entwurf fertig, Quellen folgen nach der Abnahme.',
        workItemId: item.id,
      },
      correlationId,
    });
    expect(asked.attentionItem).toMatchObject({
      kind: 'review',
      system: true,
      context: 'Drei Abschnitte sind neu.',
      workState: 'Entwurf fertig, Quellen folgen nach der Abnahme.',
      run: { id: run.id },
    });
    expect((await workItems.get({ workItemId: item.id, userId: ownerId })).workItem.status).toBe(
      'review',
    );
    expect(await openFor(item.id)).toHaveLength(1);
  });
});

/**
 * Carrying the work on (issue #140, ADR-068): the answer a paused run waited
 * for is posted into that run's conversation and starts the next run, once
 * nothing else holds the work up.
 */
describe('AttentionService resume', () => {
  async function pausedRun(workItemId: string) {
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: ownerId, title: 'Auftragslauf' },
    });
    const run = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        provider: 'mock',
        model: 'mock/model',
        messages: [],
        conversationId: conversation.id,
        workItemId,
        status: 'COMPLETED',
      },
    });
    return { conversationId: conversation.id, runId: run.id };
  }

  function assistant(runId: string): WorkItemActor {
    return { kind: 'assistant', userId: ownerId, agentLabel: null, runId };
  }

  async function runsAfter(conversationId: string, pausedRunId: string) {
    return prisma.aiRun.findMany({
      where: { conversationId, id: { not: pausedRunId } },
      select: { id: true, messages: true, workItemId: true },
    });
  }

  function contentOf(run: { messages: unknown }): string {
    const [first] = run.messages as { content: string }[];
    return first?.content ?? '';
  }

  it('posts the answer and the working state into the paused conversation', async () => {
    const item = await createItem('Gliederung');
    await setStatus(item.id, 'working');
    const paused = await pausedRun(item.id);
    const asked = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: {
        kind: 'decision',
        title: 'Kurz oder lang?',
        options: [
          { id: 'short', label: 'Kurz' },
          { id: 'long', label: 'Lang' },
        ],
        workItemId: item.id,
        workState: 'Einleitung steht, Hauptteil fehlt.',
      },
      correlationId,
    });
    expect(asked.attentionItem.run?.id).toBe(paused.runId);

    const answered = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'long', note: 'Mit Beispielen' },
      correlationId,
    });

    const [resumed] = await runsAfter(paused.conversationId, paused.runId);
    expect(resumed).toBeDefined();
    expect(resumed!.workItemId).toBe(item.id);
    const text = contentOf(resumed!);
    expect(text).toContain('Gewählt: Lang (long)');
    expect(text).toContain('Antwort: Mit Beispielen');
    expect(text).toContain('Einleitung steht, Hauptteil fehlt.');
    expect(answered.attentionItem.resolution?.resumedRunId).toBe(resumed!.id);

    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('working');
    expect(after.workItem.events.map((event) => event.kind)).toContain('run_resumed');
  });

  it('waits for the last blocking answer and then hands over all of them', async () => {
    const item = await createItem('Zwei Fragen');
    await setStatus(item.id, 'working');
    const paused = await pausedRun(item.id);
    const first = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: { kind: 'information', title: 'Welche Zielgruppe?', workItemId: item.id },
      correlationId,
    });
    const second = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: { kind: 'information', title: 'Welcher Ton?', workItemId: item.id },
      correlationId,
    });

    await attention.resolve({
      attentionItemId: first.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'Einsteiger' },
      correlationId,
    });
    expect(await runsAfter(paused.conversationId, paused.runId)).toHaveLength(0);

    await attention.resolve({
      attentionItemId: second.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'Freundlich' },
      correlationId,
    });
    const runs = await runsAfter(paused.conversationId, paused.runId);
    expect(runs).toHaveLength(1);
    expect(contentOf(runs[0]!)).toContain('Einsteiger');
    expect(contentOf(runs[0]!)).toContain('Freundlich');
  });

  it('tells the run that a stale approval approved nothing', async () => {
    const page = await prisma.document.create({
      data: {
        workspaceId,
        title: 'Zu löschen',
        orderKey: 'a0',
        createdById: ownerId,
        updatedById: ownerId,
        content: { create: { yjsState: Buffer.from([0, 0]) } },
      },
    });
    const item = await createItem('Löschen');
    await setStatus(item.id, 'working');
    const paused = await pausedRun(item.id);
    const asked = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: {
        kind: 'approval',
        title: 'Darf ich löschen?',
        action: 'Seite „Zu löschen“ leeren',
        options: [{ id: 'yes', label: 'Ja' }],
        workItemId: item.id,
        subjectPages: [{ documentId: page.id }],
      },
      correlationId,
    });
    await prisma.documentContent.update({
      where: { documentId: page.id },
      data: { yjsUpdatedAt: new Date(Date.now() + 60_000) },
    });
    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'yes' },
      correlationId,
    });
    const [resumed] = await runsAfter(paused.conversationId, paused.runId);
    expect(contentOf(resumed!)).toContain('Nicht freigegeben');
    expect(contentOf(resumed!)).not.toContain('expectedYjsUpdatedAt:');
  });

  it('records a refused resume and leaves the work in the queue', async () => {
    const item = await createItem('Ohne Budget');
    await workItems.update({
      workItemId: item.id,
      actor: human(ownerId),
      request: { budgetMicroUsd: 1 },
      correlationId,
    });
    await setStatus(item.id, 'working');
    const paused = await pausedRun(item.id);
    await prisma.aiRun.update({ where: { id: paused.runId }, data: { providerCostMicroUsd: 5 } });
    const asked = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: { kind: 'information', title: 'Weiter?', workItemId: item.id },
      correlationId,
    });
    const answered = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'Ja' },
      correlationId,
    });
    expect(answered.attentionItem.resolution?.resumeError).toBe('work_item_budget_exhausted');
    expect(await runsAfter(paused.conversationId, paused.runId)).toHaveLength(0);
    const after = await workItems.get({ workItemId: item.id, userId: ownerId });
    expect(after.workItem.status).toBe('queued');
    expect(after.workItem.events.map((event) => event.kind)).toContain('resume_failed');
  });

  it('carries a returned review on in the run that asked for it', async () => {
    const item = await createItem('Rückgabe');
    await setStatus(item.id, 'working');
    const paused = await pausedRun(item.id);
    const asked = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: { kind: 'review', title: 'Fertig zur Prüfung', workItemId: item.id },
      correlationId,
    });
    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'return', note: 'Fazit fehlt' },
      correlationId,
    });
    const [resumed] = await runsAfter(paused.conversationId, paused.runId);
    expect(contentOf(resumed!)).toContain('zurückgegeben (return)');
    expect(contentOf(resumed!)).toContain('Fazit fehlt');
  });

  it('leaves work a person holds to that person', async () => {
    const item = await createItem('Menschensache');
    await workItems.update({
      workItemId: item.id,
      actor: human(ownerId),
      request: { assignee: { kind: 'human', userId: ownerId }, status: 'working' },
      correlationId,
    });
    const paused = await pausedRun(item.id);
    const asked = await attention.request({
      workspaceId,
      actor: assistant(paused.runId),
      request: { kind: 'information', title: 'Frage', workItemId: item.id },
      correlationId,
    });
    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'Antwort' },
      correlationId,
    });
    expect(await runsAfter(paused.conversationId, paused.runId)).toHaveLength(0);
  });
});

describe('AttentionService chat questions (issue #275)', () => {
  async function chatRun() {
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: ownerId, title: 'Chat' },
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
    return { conversationId: conversation.id, runId: run.id };
  }

  function assistant(runId: string): WorkItemActor {
    return { kind: 'assistant', userId: ownerId, agentLabel: null, runId };
  }

  async function ask(runId: string, title = 'Kurz oder lang?') {
    return attention.request({
      workspaceId,
      actor: assistant(runId),
      request: {
        kind: 'decision',
        title,
        options: [
          { id: '1', label: 'Kurz' },
          { id: '2', label: 'Lang' },
        ],
        noteMode: 'optional',
      },
      correlationId,
    });
  }

  async function runsAfter(conversationId: string, askingRunId: string) {
    return prisma.aiRun.findMany({
      where: { conversationId, id: { not: askingRunId } },
      select: { id: true, messages: true },
    });
  }

  it('makes a chat run question block and puts it in front of the person chatting', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);
    expect(asked.attentionItem).toMatchObject({
      blocking: true,
      recipientId: ownerId,
      workItem: null,
      run: { id: chat.runId, conversationId: chat.conversationId },
    });
    const listed = await attention.list({
      userId: ownerId,
      query: { scope: 'all', status: 'open', conversationId: chat.conversationId, limit: 100 },
    });
    expect(listed.attentionItems.map((item) => item.id)).toEqual([asked.attentionItem.id]);
  });

  it('posts the chosen answer into the chat as the next message', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);
    const answered = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: '2', note: 'Mit Beispielen' },
      correlationId,
    });
    const [next] = await runsAfter(chat.conversationId, chat.runId);
    expect(next).toBeDefined();
    const [first] = next!.messages as { content: string }[];
    expect(first?.content).toBe('Lang\n\nMit Beispielen');
    expect(answered.attentionItem.resolution?.resumedRunId).toBe(next!.id);
  });

  it('takes a free answer beside the offered options, but not on a system item', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);
    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { note: 'Mittel, bitte' },
      correlationId,
    });
    const [next] = await runsAfter(chat.conversationId, chat.runId);
    const [first] = next!.messages as { content: string }[];
    expect(first?.content).toBe('Mittel, bitte');

    const item = await createItem('Systemfrage');
    await setStatus(item.id, 'review');
    const [review] = await openFor(item.id);
    await expect(
      attention.resolve({
        attentionItemId: review!.id,
        actor: human(ownerId),
        via: 'browser',
        request: { note: 'Nur Worte' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'attention_option_invalid' });
  });

  it('waits for the last question of the run and then posts every answer once', async () => {
    const chat = await chatRun();
    const first = await ask(chat.runId, 'Erste Frage');
    const second = await ask(chat.runId, 'Zweite Frage');
    await attention.resolve({
      attentionItemId: first.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: '1' },
      correlationId,
    });
    expect(await runsAfter(chat.conversationId, chat.runId)).toHaveLength(0);
    await attention.resolve({
      attentionItemId: second.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: '2' },
      correlationId,
    });
    const runs = await runsAfter(chat.conversationId, chat.runId);
    expect(runs).toHaveLength(1);
    const [message] = runs[0]!.messages as { content: string }[];
    expect(message?.content).toBe('„Erste Frage“\nKurz\n\n„Zweite Frage“\nLang');
  });

  it('settles the open questions as overtaken when the person writes on instead', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);
    const settled = await supersedeChatQuestions(prisma, chat.conversationId, human(ownerId));
    expect(settled).toEqual({ settled: [asked.attentionItem.id], released: [] });
    const after = await attention.get({ attentionItemId: asked.attentionItem.id, userId: ownerId });
    expect(after.attentionItem.status).toBe('obsolete');
    expect(after.attentionItem.resolution?.reason).toBe('chat_moved_on');
  });

  it('lets go of a chat’s approval when the person writes on, and leaves it to the person', async () => {
    const chat = await chatRun();
    const asked = await attention.request({
      workspaceId,
      actor: assistant(chat.runId),
      request: {
        kind: 'approval',
        title: 'Darf ich die Seite leeren?',
        action: 'Seite leeren',
        options: [{ id: 'yes', label: 'Ja' }],
      },
      correlationId,
    });
    expect(asked.attentionItem).toMatchObject({ blocking: true, status: 'open' });

    const moved = await supersedeChatQuestions(prisma, chat.conversationId, human(ownerId));
    expect(moved).toEqual({ settled: [], released: [asked.attentionItem.id] });

    for (const actor of [assistant(chat.runId), agent(ownerId)]) {
      await expect(
        attention.resolve({
          attentionItemId: asked.attentionItem.id,
          actor,
          via: 'browser',
          request: { optionId: 'yes' },
          correlationId,
        }),
      ).rejects.toMatchObject({ code: 'attention_human_only' });
    }
    const open = await attention.get({ attentionItemId: asked.attentionItem.id, userId: ownerId });
    expect(open.attentionItem).toMatchObject({ status: 'open', blocking: false, resolution: null });

    const given = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(ownerId),
      via: 'browser',
      request: { optionId: 'yes' },
      correlationId,
    });
    expect(given.attentionItem).toMatchObject({ status: 'resolved' });
    // Let go of, so the answer posts nothing into a chat that moved on.
    expect(await runsAfter(chat.conversationId, chat.runId)).toHaveLength(0);
  });

  it('leaves a chat’s question to the run that answers it for the person', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId, 'Kurz oder lang, bitte?');
    const answered = await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: assistant(chat.runId),
      via: 'browser',
      request: { optionId: '1' },
      correlationId,
    });
    expect(answered.attentionItem).toMatchObject({ status: 'resolved' });
  });
});

/**
 * A chat's question belongs to the chat (issue #420, ADR-108). Its run is the
 * requester's alone, and so is what it asks: anybody else is answered as if
 * the item did not exist, whatever their role, and an answer is carried into
 * the chat only when it comes from the person chatting.
 */
describe('AttentionService keeps a chat’s questions with the person chatting', () => {
  let colleagueId: string;

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const colleague = await prisma.user.create({
      data: { email: `att-admin-${suffix}@exocortex.test`, name: 'Admin', emailVerified: true },
    });
    colleagueId = colleague.id;
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: colleagueId, role: 'ADMIN' },
    });
  });

  afterAll(async () => {
    await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: colleagueId } });
    await prisma.user.deleteMany({ where: { id: colleagueId } });
  });

  async function chatRun() {
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: ownerId, title: 'Privat' },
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
    return { conversationId: conversation.id, runId: run.id };
  }

  async function ask(runId: string, recipientId?: string) {
    return attention.request({
      workspaceId,
      actor: { kind: 'assistant', userId: ownerId, agentLabel: null, runId },
      request: {
        kind: 'decision',
        title: 'Welche Fassung?',
        options: [
          { id: '1', label: 'Erste' },
          { id: '2', label: 'Zweite' },
        ],
        noteMode: 'optional',
        ...(recipientId === undefined ? {} : { recipientId }),
      },
      correlationId,
    });
  }

  async function laterRuns(conversationId: string, askingRunId: string) {
    return prisma.aiRun.count({ where: { conversationId, id: { not: askingRunId } } });
  }

  it('answers anybody else as if the question did not exist', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);
    const id = asked.attentionItem.id;

    for (const userId of [colleagueId, guestId]) {
      await expect(attention.get({ attentionItemId: id, userId })).rejects.toMatchObject({
        code: 'not_found',
      });
      await expect(
        attention.resolve({
          attentionItemId: id,
          actor: human(userId),
          via: 'browser',
          request: { optionId: '1' },
          correlationId,
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
    }
    expect(await laterRuns(chat.conversationId, chat.runId)).toBe(0);
    const still = await attention.get({ attentionItemId: id, userId: ownerId });
    expect(still.attentionItem.status).toBe('open');
  });

  it('leaves a chat’s questions out of everybody else’s lists', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId);

    for (const userId of [colleagueId, guestId]) {
      const all = await attention.list({
        userId,
        query: { scope: 'all', status: 'all', limit: 100 },
      });
      expect(all.attentionItems.map((item) => item.id)).not.toContain(asked.attentionItem.id);
      await expect(
        attention.list({
          userId,
          query: { scope: 'all', status: 'all', runId: chat.runId, limit: 100 },
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
      await expect(
        attention.list({
          userId,
          query: { scope: 'all', status: 'all', conversationId: chat.conversationId, limit: 100 },
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
    }

    const own = await attention.list({
      userId: ownerId,
      query: { scope: 'all', status: 'open', runId: chat.runId, limit: 100 },
    });
    expect(own.attentionItems.map((item) => item.id)).toEqual([asked.attentionItem.id]);
  });

  it('never carries somebody else’s answer into the chat', async () => {
    const chat = await chatRun();
    const asked = await ask(chat.runId, colleagueId);
    expect(asked.attentionItem.blocking).toBe(false);

    const theirs = await attention.list({
      userId: colleagueId,
      query: { scope: 'for_me', status: 'open', limit: 100 },
    });
    expect(theirs.attentionItems.map((item) => item.id)).toContain(asked.attentionItem.id);
    await attention.resolve({
      attentionItemId: asked.attentionItem.id,
      actor: human(colleagueId),
      via: 'browser',
      request: { optionId: '2' },
      correlationId,
    });
    expect(await laterRuns(chat.conversationId, chat.runId)).toBe(0);
  });

  it('lets a question raised before this rule stop holding the chat', async () => {
    const chat = await chatRun();
    // The shape the old rule left behind: blocking, and put to somebody else.
    const legacy = await prisma.attentionItem.create({
      data: {
        workspaceId,
        kind: 'DECISION',
        title: 'Alte Frage',
        recipientId: colleagueId,
        raisedByKind: 'ASSISTANT',
        raisedById: ownerId,
        aiRunId: chat.runId,
        options: [{ id: '1', label: 'Ja' }],
        noteMode: 'OPTIONAL',
        blocking: true,
      },
    });
    for (const userId of [colleagueId, ownerId]) {
      await expect(
        attention.resolve({
          attentionItemId: legacy.id,
          actor: human(userId),
          via: 'browser',
          request: { optionId: '1' },
          correlationId,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }

    const migration = join(
      __dirname,
      '../../../../packages/database/prisma/migrations',
      '20270109010000_chat_questions_to_others_stop_waiting/migration.sql',
    );
    await prisma.$executeRawUnsafe(readFileSync(migration, 'utf8'));
    const after = await prisma.attentionItem.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(after).toMatchObject({ blocking: false, status: 'OPEN' });

    await attention.resolve({
      attentionItemId: legacy.id,
      actor: human(colleagueId),
      via: 'browser',
      request: { optionId: '1' },
      correlationId,
    });
    expect(await laterRuns(chat.conversationId, chat.runId)).toBe(0);
  });

  it('refuses the list to a credential confined to pages', async () => {
    await expect(
      runWithRequestContext(
        {
          correlationId,
          pageScopes: { tokenId: 'test-token', declared: true, scopes: [] },
        },
        () =>
          attention.list({ userId: ownerId, query: { scope: 'all', status: 'all', limit: 100 } }),
      ),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
  });
});

/**
 * What a run may ask (issue #425): about its own work only, and an eval
 * attempt's run nobody in particular and about no work item.
 */
describe('AttentionService questions a run may ask', () => {
  const evalRunIds: string[] = [];

  afterAll(async () => {
    await prisma.attentionItem.deleteMany({ where: { workspaceId } });
    await prisma.aiRun.deleteMany({ where: { workspaceId } });
    await prisma.evalAttempt.deleteMany({ where: { evalRunId: { in: evalRunIds } } });
    await prisma.evalRun.deleteMany({ where: { id: { in: evalRunIds } } });
  });

  async function run(workItemId: string | null, evaluated = false): Promise<string> {
    let evalAttemptId: string | null = null;
    if (evaluated) {
      const evalRun = await prisma.evalRun.create({
        data: { workspaceId, variants: [], repetitions: 1 },
      });
      evalRunIds.push(evalRun.id);
      const attempt = await prisma.evalAttempt.create({
        data: {
          evalRunId: evalRun.id,
          workspaceId,
          caseRevision: 1,
          caseSnapshot: {},
          variant: {},
          variantLabel: 'Standard',
          repetition: 1,
          position: 0,
          status: 'RUNNING',
        },
      });
      evalAttemptId = attempt.id;
    }
    const created = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        provider: 'mock',
        model: 'mock/model',
        messages: [],
        workItemId,
        evalAttemptId,
        status: 'RUNNING',
      },
    });
    return created.id;
  }

  function ask(runId: string, extra: { workItemId?: string; recipientId?: string }) {
    return attention.request({
      workspaceId,
      actor: { kind: 'assistant', userId: ownerId, agentLabel: null, runId },
      request: { kind: 'information', title: 'Welche Quelle gilt?', blocking: false, ...extra },
      correlationId,
    });
  }

  it('keeps an eval attempt from asking a person or about a work item', async () => {
    const item = await createItem('Echte Arbeit');
    const runId = await run(null, true);
    await expect(ask(runId, { workItemId: item.id })).rejects.toMatchObject({
      code: 'eval_replay_refused',
    });
    await expect(ask(runId, { recipientId: ownerId })).rejects.toMatchObject({
      code: 'eval_replay_refused',
    });
    expect(await openFor(item.id)).toHaveLength(0);
  });

  it('lets a run ask about its own work, and about no other work item', async () => {
    const own = await createItem('Eigene Frage');
    const other = await createItem('Fremde Frage');
    const runId = await run(own.id);
    const asked = await ask(runId, { workItemId: own.id });
    expect(asked.attentionItem.workItem?.id).toBe(own.id);
    await expect(ask(runId, { workItemId: other.id })).rejects.toMatchObject({
      code: 'work_item_outside_run',
    });
    await expect(ask(await run(null), { workItemId: other.id })).rejects.toMatchObject({
      code: 'work_item_outside_run',
    });
    expect(await openFor(other.id)).toHaveLength(0);
  });

  it('lets a run settle nothing about another work item', async () => {
    const own = await createItem('Eigene Arbeit zum Antworten');
    const other = await createItem('Fremde Arbeit mit Frage');
    const asked = await attention.request({
      workspaceId,
      actor: human(ownerId),
      request: {
        kind: 'decision',
        title: 'Kurz oder lang?',
        options: [
          { id: 'short', label: 'Kurz' },
          { id: 'long', label: 'Lang' },
        ],
        workItemId: other.id,
      },
      correlationId,
    });
    const runActor = {
      kind: 'assistant' as const,
      userId: ownerId,
      agentLabel: null,
      runId: await run(own.id),
    };
    await expect(
      attention.resolve({
        attentionItemId: asked.attentionItem.id,
        actor: runActor,
        via: 'browser',
        request: { optionId: 'short' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    await expect(
      attention.withdraw({
        attentionItemId: asked.attentionItem.id,
        actor: runActor,
        request: {},
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    expect(await openFor(other.id)).toHaveLength(1);
  });
});
