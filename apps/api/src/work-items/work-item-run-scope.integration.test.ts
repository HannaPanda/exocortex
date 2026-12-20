import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { type PostConversationMessageResponse } from '@exocortex/contracts';
import { agentProfileSnapshot, createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AgentProfilesService } from '../agent-profiles/agent-profiles.service';
import { type ConversationsService } from '../ai/conversations.service';
import { OutboxService } from '../common/outbox.service';
import { SettingsService } from '../platform/settings.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { type WorkItemActor } from './work-item-actor';
import { WorkItemCheckpointsService } from './work-item-checkpoints.service';
import { WorkItemDelegationService } from './work-item-delegation.service';
import { WorkItemsService } from './work-items.service';

/**
 * A run of the built-in AI and the work items it reaches (issue #425).
 *
 * The run is named the way the controllers name it (`fromRun`, the signed run
 * id of its service token), and what it may reach is read from its row: the
 * work item it was started on, the profile it started under, and whether it
 * is an eval attempt's replay. A person and an agent's own token name no run
 * and keep every power they had.
 */
loadDotEnv();

const correlationId = 'test-correlation';

let prisma: PrismaClient;
let workItems: WorkItemsService;
let checkpoints: WorkItemCheckpointsService;
let delegation: WorkItemDelegationService;
let workspaceId: string;
let ownerId: string;

const realtime = { emit: async () => undefined } as unknown as RealtimeService;
const logger = createLogger({ name: 'api-test', level: 'silent' });

function human(): WorkItemActor {
  return { kind: 'human', userId: ownerId, agentLabel: null };
}

function assistant(runId: string): WorkItemActor {
  return { kind: 'assistant', userId: ownerId, agentLabel: null, runId };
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
          status: 'COMPLETED',
        },
      });
      return {
        run: {
          id: run.id,
          status: 'completed',
          model: run.model,
          createdAt: run.createdAt.toISOString(),
        } as PostConversationMessageResponse['run'],
      };
    },
  } as unknown as ConversationsService;

  checkpoints = new WorkItemCheckpointsService(prisma, access, realtime);
  const outbox = new OutboxService(prisma, logger);
  const profiles = new AgentProfilesService(prisma, access, outbox);
  workItems = new WorkItemsService(
    prisma,
    access,
    realtime,
    conversations,
    checkpoints,
    profiles,
    new SettingsService(prisma, logger, outbox),
  );
  delegation = new WorkItemDelegationService(prisma, logger, access, workItems, conversations);
  delegation.onModuleInit();

  const suffix = Date.now().toString(36);
  const owner = await prisma.user.create({
    data: { email: `wrs-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
  });
  ownerId = owner.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Run scope ${suffix}`,
      slug: `run-scope-${suffix}`,
      members: { create: { userId: ownerId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
});

afterAll(async () => {
  await prisma.aiRun.deleteMany({ where: { workspaceId } });
  await prisma.evalAttempt.deleteMany({ where: { workspaceId } });
  await prisma.evalRun.deleteMany({ where: { workspaceId } });
  await prisma.workItem.deleteMany({ where: { workspaceId } });
  await prisma.agentProfile.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: ownerId } });
  await prisma.$disconnect();
});

async function item(title: string, extra: Record<string, unknown> = {}) {
  const response = await workItems.create({
    workspaceId,
    actor: human(),
    request: { title, goal: `Ziel von ${title}`, assignee: { kind: 'assistant' }, ...extra },
    correlationId,
    mayChooseProfile: true,
  });
  return response.workItem;
}

/** A run as the worker writes it: on a work item or none, under a profile or none. */
async function runOn(
  workItemId: string | null,
  options: { profileId?: string; evalAttemptId?: string } = {},
): Promise<string> {
  const profile =
    options.profileId === undefined
      ? null
      : await prisma.agentProfile.findUniqueOrThrow({ where: { id: options.profileId } });
  const run = await prisma.aiRun.create({
    data: {
      workspaceId,
      createdById: ownerId,
      provider: 'mock',
      model: 'mock/model',
      messages: [],
      workItemId,
      status: 'RUNNING',
      ...(profile === null
        ? {}
        : {
            agentProfileId: profile.id,
            agentProfileSnapshot: agentProfileSnapshot({ row: profile, source: 'work_item' }),
          }),
      ...(options.evalAttemptId === undefined ? {} : { evalAttemptId: options.evalAttemptId }),
    },
  });
  return run.id;
}

async function evalAttempt(): Promise<string> {
  const evalRun = await prisma.evalRun.create({
    data: { workspaceId, variants: [], repetitions: 1 },
  });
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
  return attempt.id;
}

describe('a run changing a work item', () => {
  it('reports progress on its own item, ticking criteria included', async () => {
    const own = await item('Eigener Auftrag', {
      acceptanceCriteria: [{ text: 'Quellen genannt', met: false }],
    });
    const runId = await runOn(own.id);
    const updated = await workItems.update({
      workItemId: own.id,
      actor: assistant(runId),
      request: {
        status: 'review',
        result: 'Entwurf steht.',
        acceptanceCriteria: [{ text: 'Quellen genannt', met: true }],
      },
      correlationId,
      fromRun: runId,
    });
    expect(updated.workItem.status).toBe('review');
    expect(updated.workItem.acceptanceCriteria[0]?.met).toBe(true);
  });

  it('sets none of its terms, not even on its own item', async () => {
    const parent = await item('Oberauftrag', { budgetMicroUsd: 1_000 });
    const own = await item('Mit Budget', { budgetMicroUsd: 500, parentId: parent.id });
    const runId = await runOn(own.id);
    const asRun = (request: Parameters<WorkItemsService['update']>[0]['request']) =>
      workItems.update({
        workItemId: own.id,
        actor: assistant(runId),
        request,
        correlationId,
        fromRun: runId,
      });

    for (const request of [
      { budgetMicroUsd: null },
      { budgetMicroUsd: 1_000_000 },
      { parentId: null },
      { assignee: { kind: 'assistant' as const } },
      { priority: 'urgent' as const },
      { goal: 'Ein anderes Ziel' },
      { acceptanceCriteria: [{ text: 'Neu geschrieben', met: true }] },
    ]) {
      await expect(asRun(request)).rejects.toMatchObject({ code: 'work_item_terms_human_only' });
    }
    const after = await workItems.get({ workItemId: own.id, userId: ownerId });
    expect(after.workItem.budgetMicroUsd).toBe(500);
    expect(after.workItem.parentId).toBe(parent.id);
    expect(after.workItem.priority).toBe('normal');
  });

  it('reaches the parts it handed on, and no other item', async () => {
    const own = await item('Mein Teil');
    const child = await item('Abgegeben', { parentId: own.id });
    const other = await item('Fremde Arbeit');
    const runId = await runOn(own.id);

    const done = await workItems.update({
      workItemId: child.id,
      actor: assistant(runId),
      request: { status: 'cancelled', statusReason: 'Nicht mehr nötig' },
      correlationId,
      fromRun: runId,
    });
    expect(done.workItem.status).toBe('cancelled');

    await expect(
      workItems.update({
        workItemId: other.id,
        actor: assistant(runId),
        request: { status: 'cancelled' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    await expect(
      workItems.addNote({
        workItemId: other.id,
        actor: assistant(runId),
        request: { note: 'Hallo' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    await expect(
      checkpoints.record({
        workItemId: other.id,
        actor: assistant(runId),
        request: { trigger: 'step', summary: 'Stand' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    expect((await workItems.get({ workItemId: other.id, userId: ownerId })).workItem.status).toBe(
      'queued',
    );
  });

  it('refuses a chat turn, which has no work item of its own', async () => {
    const other = await item('Aus dem Chat');
    const runId = await runOn(null);
    await expect(
      workItems.update({
        workItemId: other.id,
        actor: assistant(runId),
        request: { status: 'done' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
  });

  it('lets a turn in a work item conversation report on that work, and no other', async () => {
    const own = await item('Mit Gespräch');
    const other = await item('Ohne Gespräch');
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: ownerId, title: 'Auftragslauf' },
    });
    const turn = async (workItemId: string | null) =>
      (
        await prisma.aiRun.create({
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
        })
      ).id;
    await turn(own.id);
    // The person typed into the work item's conversation: no work item of its own.
    const followUp = await turn(null);

    const noted = await workItems.addNote({
      workItemId: own.id,
      actor: assistant(followUp),
      request: { note: 'Nachgefragt' },
      correlationId,
      fromRun: followUp,
    });
    expect(noted.workItem.id).toBe(own.id);
    await expect(
      workItems.addNote({
        workItemId: other.id,
        actor: assistant(followUp),
        request: { note: 'Daneben' },
        correlationId,
        fromRun: followUp,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
    // It creates work as the person would, not as a part of the item.
    const created = await workItems.create({
      workspaceId,
      actor: assistant(followUp),
      request: { title: 'Aus dem Gespräch', goal: 'Etwas.' },
      correlationId,
      fromRun: followUp,
    });
    expect(created.workItem.parentId).toBeNull();
  });

  it('leaves a person and an agent with its own token as they were', async () => {
    const own = await item('Menschensache', { budgetMicroUsd: 100 });
    const updated = await workItems.update({
      workItemId: own.id,
      actor: { kind: 'agent', userId: ownerId, agentLabel: 'Claude Code' },
      request: { budgetMicroUsd: 900, priority: 'high', goal: 'Neu' },
      correlationId,
      mayLoosenWriteMode: true,
    });
    expect(updated.workItem.budgetMicroUsd).toBe(900);
  });
});

describe('a run handing work on', () => {
  it('hands on parts of its own work only', async () => {
    const own = await item('Großer Auftrag');
    const other = await item('Daneben');
    const runId = await runOn(own.id);

    await expect(
      delegation.delegate({
        parentId: other.id,
        actor: assistant(runId),
        request: { title: 'Teil', goal: 'Etwas.', start: false },
        correlationId,
        mayLoosen: false,
        callerWriteCeiling: 'direct',
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });

    const handed = await delegation.delegate({
      parentId: own.id,
      actor: assistant(runId),
      request: { title: 'Teil', goal: 'Etwas.', start: false },
      correlationId,
      mayLoosen: false,
      callerWriteCeiling: 'direct',
      fromRun: runId,
    });
    expect(handed.workItem.parentId).toBe(own.id);
  });

  it('never hands on under a looser profile than its own', async () => {
    const strict = await prisma.agentProfile.create({
      data: {
        workspaceId,
        name: 'Streng für den Lauf',
        toolDomains: ['pages'],
        writeMode: 'PROPOSE',
        maxToolIterations: 5,
      },
    });
    const loose = await prisma.agentProfile.create({
      data: { workspaceId, name: 'Weit für den Lauf', writeMode: 'DIRECT' },
    });
    // A person loosened the item after the run started; the run keeps what
    // it started under, and so does every part it hands on.
    const own = await item('Unter strengem Profil', { agentProfileId: loose.id });
    const runId = await runOn(own.id, { profileId: strict.id });

    await expect(
      delegation.delegate({
        parentId: own.id,
        actor: assistant(runId),
        request: { title: 'Weiter Teil', goal: 'Mehr dürfen.', start: false },
        correlationId,
        mayLoosen: false,
        callerWriteCeiling: 'direct',
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_profile_looser_than_run' });
    await expect(
      delegation.delegate({
        parentId: own.id,
        actor: assistant(runId),
        request: {
          title: 'Weiter Teil',
          goal: 'Mehr dürfen.',
          start: false,
          agentProfileId: loose.id,
        },
        correlationId,
        mayLoosen: false,
        callerWriteCeiling: 'direct',
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_profile_looser_than_run' });

    const narrow = await delegation.delegate({
      parentId: own.id,
      actor: assistant(runId),
      request: { title: 'Enger Teil', goal: 'Lesen.', start: false, agentProfileId: strict.id },
      correlationId,
      mayLoosen: false,
      callerWriteCeiling: 'direct',
      fromRun: runId,
    });
    expect(narrow.workItem.agentProfile?.id).toBe(strict.id);
  });

  it('creates a new item as a part of its own work', async () => {
    const own = await item('Mit eigenem Teil');
    const other = await item('Fremder Oberauftrag');
    const runId = await runOn(own.id);

    const created = await workItems.create({
      workspaceId,
      actor: assistant(runId),
      request: { title: 'Ohne Oberauftrag', goal: 'Etwas.' },
      correlationId,
      fromRun: runId,
    });
    expect(created.workItem.parentId).toBe(own.id);
    const parent = await workItems.get({ workItemId: own.id, userId: ownerId });
    expect(parent.workItem.events.some((event) => event.kind === 'delegated')).toBe(true);

    await expect(
      workItems.create({
        workspaceId,
        actor: assistant(runId),
        request: { title: 'Woanders', goal: 'Etwas.', parentId: other.id },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'work_item_outside_run' });
  });

  it('starts runs on the parts it handed on, never on other work or itself', async () => {
    const own = await item('Startet Teile');
    const child = await item('Ein Teil', { parentId: own.id });
    const other = await item('Nicht meins');
    const runId = await runOn(own.id);
    const start = (workItemId: string) =>
      workItems.startRun({
        workItemId,
        actor: assistant(runId),
        request: {},
        correlationId,
        fromRun: runId,
      });

    await expect(start(other.id)).rejects.toMatchObject({ code: 'work_item_outside_run' });
    await expect(start(own.id)).rejects.toMatchObject({ code: 'work_item_outside_run' });
    expect((await start(child.id)).run.id).toBeDefined();
  });
});

describe('an eval attempt run', () => {
  it('reaches no work item, starts nothing and creates nothing', async () => {
    const target = await item('Echter Auftrag');
    const runId = await runOn(null, { evalAttemptId: await evalAttempt() });

    await expect(
      workItems.update({
        workItemId: target.id,
        actor: assistant(runId),
        request: { status: 'done' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'eval_replay_refused' });
    await expect(
      workItems.addNote({
        workItemId: target.id,
        actor: assistant(runId),
        request: { note: 'Aus dem Eval' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'eval_replay_refused' });
    await expect(
      delegation.delegate({
        parentId: target.id,
        actor: assistant(runId),
        request: { title: 'Teil', goal: 'Etwas.' },
        correlationId,
        mayLoosen: false,
        callerWriteCeiling: 'direct',
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'eval_replay_refused' });
    await expect(
      workItems.startRun({
        workItemId: target.id,
        actor: assistant(runId),
        request: {},
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'eval_replay_refused' });
    await expect(
      workItems.create({
        workspaceId,
        actor: assistant(runId),
        request: { title: 'Aus dem Eval', goal: 'Etwas.' },
        correlationId,
        fromRun: runId,
      }),
    ).rejects.toMatchObject({ code: 'eval_replay_refused' });
    const runs = await prisma.aiRun.count({ where: { workItemId: target.id } });
    expect(runs).toBe(0);
  });
});
