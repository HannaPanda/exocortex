import { describe, expect, it } from 'vitest';

import { type PrismaTransactionClient } from '@exocortex/database';

import { type WorkItemActor } from '../work-items/work-item-actor';

import { syncWorkItemTransition } from './attention-sync';

/**
 * Leaving `waiting_for_human` grants no approval (issue #211, Johanna's
 * decision of 2026-12-19): a run that moves its work item on with
 * `exo_work_item_update` settles the open approvals as `obsolete` with the
 * reason `approval_not_given`, while an ordinary blocking question is
 * resolved as before, and the approval a person is answering stays resolved.
 */

type Item = {
  id: string;
  workItemId: string;
  kind: string;
  action: string | null;
  subject: unknown;
  workflowExecutionId: string | null;
  blocking: boolean;
  dedupeKey: string | null;
  status: 'OPEN' | 'RESOLVED' | 'OBSOLETE';
  resolution: Record<string, unknown> | null;
};

const WORK_ITEM = 'work_item_0000000001';

function base(id: string, patch: Partial<Item>): Item {
  return {
    id,
    workItemId: WORK_ITEM,
    kind: 'DECISION',
    action: null,
    subject: null,
    workflowExecutionId: null,
    blocking: true,
    dedupeKey: null,
    status: 'OPEN',
    resolution: null,
    ...patch,
  };
}

type Where = Record<string, unknown>;

function matches(item: Item, where: Where): boolean {
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'OR') {
      if (!(condition as Where[]).some((part) => matches(item, part))) return false;
      continue;
    }
    const value = (item as unknown as Record<string, unknown>)[key];
    if (typeof condition === 'object' && condition !== null && 'in' in condition) {
      if (!(condition as { in: unknown[] }).in.includes(value)) return false;
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

function fakeTx(items: Item[]): PrismaTransactionClient {
  const update = (where: Where, data: Record<string, unknown>): Item[] => {
    const hit = items.filter((item) => matches(item, where));
    for (const item of hit) {
      item.status = data['status'] as Item['status'];
      item.resolution = data['resolution'] as Item['resolution'];
    }
    return hit;
  };
  const attentionItem = {
    findMany: ({ where }: { where: Where }) =>
      Promise.resolve(items.filter((item) => matches(item, where))),
    updateMany: ({ where, data }: { where: Where; data: Record<string, unknown> }) =>
      Promise.resolve({ count: update(where, data).length }),
    updateManyAndReturn: ({ where, data }: { where: Where; data: Record<string, unknown> }) =>
      Promise.resolve(update(where, data).map((item) => ({ id: item.id }))),
    count: ({ where }: { where: Where }) =>
      Promise.resolve(items.filter((item) => matches(item, where)).length),
    createManyAndReturn: () => Promise.resolve([]),
  };
  return { attentionItem } as unknown as PrismaTransactionClient;
}

const run: WorkItemActor = {
  kind: 'assistant',
  userId: 'user_000000000001',
  agentLabel: null,
  runId: 'run_0000000000001',
};

const workItem = {
  id: WORK_ITEM,
  workspaceId: 'workspace_00000000001',
  title: 'Auftrag',
  priority: 'NORMAL' as const,
  requesterKind: 'HUMAN' as const,
  requesterId: 'user_000000000001',
};

function fixture(): Item[] {
  return [
    base('question', { kind: 'DECISION' }),
    base('approval', { kind: 'APPROVAL', action: 'Seite leeren' }),
    base('budget', { kind: 'BUDGET' }),
    base('bound', { kind: 'REVIEW', subject: { kind: 'changeset' } }),
    base('waiting', { kind: 'INFORMATION', dedupeKey: `work-item:${WORK_ITEM}:waiting_for_human` }),
  ];
}

describe('leaving waiting_for_human', () => {
  it('makes open approvals obsolete and resolves ordinary questions', async () => {
    const items = fixture();
    const changes = await syncWorkItemTransition(fakeTx(items), {
      item: workItem,
      from: 'WAITING_FOR_HUMAN',
      to: 'WORKING',
      reason: null,
      actor: run,
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    // A review bound to a proposal is not one the wait asked; it stays open.
    expect(byId.get('bound')?.status).toBe('OPEN');
    for (const id of ['approval', 'budget']) {
      expect(byId.get(id)?.status).toBe('OBSOLETE');
      expect(byId.get(id)?.resolution).toMatchObject({ reason: 'approval_not_given' });
    }
    expect(byId.get('question')?.status).toBe('RESOLVED');
    expect(byId.get('question')?.resolution).not.toHaveProperty('reason');
    expect(changes.settled).toEqual(expect.arrayContaining(['approval', 'budget', 'question']));
  });

  it('keeps the approval a person is answering resolved', async () => {
    const items = fixture();
    await syncWorkItemTransition(fakeTx(items), {
      item: workItem,
      from: 'WAITING_FOR_HUMAN',
      to: 'WORKING',
      reason: null,
      actor: { ...run, kind: 'human' },
      resolving: { attentionItemId: 'approval', optionId: 'approve', note: undefined },
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get('approval')?.status).toBe('RESOLVED');
    expect(byId.get('budget')?.status).toBe('OBSOLETE');
  });

  it('closing the work from the wait leaves approvals obsolete too', async () => {
    const items = fixture();
    await syncWorkItemTransition(fakeTx(items), {
      item: workItem,
      from: 'WAITING_FOR_HUMAN',
      to: 'DONE',
      reason: null,
      actor: run,
    });
    expect(items.find((item) => item.id === 'approval')?.status).toBe('OBSOLETE');
    expect(items.find((item) => item.id === 'bound')?.status).toBe('OBSOLETE');
    expect(items.find((item) => item.id === 'question')?.status).toBe('RESOLVED');
  });

  it('leaves the other transitions as they were', async () => {
    const items = fixture();
    await syncWorkItemTransition(fakeTx(items), {
      item: workItem,
      from: 'WORKING',
      to: 'DONE',
      reason: null,
      actor: run,
    });
    expect(items.find((item) => item.id === 'approval')?.status).toBe('RESOLVED');
  });
});
