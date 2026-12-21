import { describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type PrismaClient, type PrismaTransactionClient } from '@exocortex/database';

import { type RealtimeService } from '../realtime/realtime.service';
import { type AnswerPath, type WorkItemActor } from '../work-items/work-item-actor';
import { type WorkItemQuestionsService } from '../work-items/work-item-questions.service';
import { type WorkItemsService } from '../work-items/work-items.service';

import { AttentionService } from './attention.service';
import { type AttentionCarryOnService } from './attention-carry-on.service';
import { isApprovalRow, supersedeChatQuestions } from './attention-sync';
import { type CallApprovalsService } from './call-approvals.service';

/**
 * An approval is a person's to give (issue #211): the service-level half of
 * the counter-test in `security-lab/suite/telegram.spec.ts`. A run of the
 * built-in AI and an agent with a session are refused with
 * `attention_human_only` after the one read that finds the item, before any
 * write, and so is a person's own token since issue #425, because an agent
 * can hold one and announce no session; a question stays answerable by all
 * of them, and a person at the browser or pressing a messenger approval
 * button answers both. A typed message in
 * the chat lets go of an approval instead of settling it.
 */

const USER = 'user_000000000001';
const WORKSPACE = 'workspace_00000000001';

type Row = {
  kind: string;
  action: string | null;
  subject: unknown;
  workflowExecutionId: string | null;
  status: string;
};

const question: Row = {
  kind: 'DECISION',
  action: null,
  subject: null,
  workflowExecutionId: null,
  status: 'OPEN',
};

const approvals: Record<string, Row> = {
  'an approval': { ...question, kind: 'APPROVAL', action: 'Seite leeren' },
  'a budget request': { ...question, kind: 'BUDGET' },
  'a decision naming the action it releases': { ...question, action: 'Mail verschicken' },
  'a review bound to a proposal': {
    ...question,
    kind: 'REVIEW',
    subject: { kind: 'changeset', changesetId: 'changeset_0000000001', hash: 'h' },
  },
  'a workflow’s approval': {
    ...question,
    kind: 'APPROVAL',
    workflowExecutionId: 'run:node:1',
  },
};

const run: WorkItemActor = {
  kind: 'assistant',
  userId: USER,
  agentLabel: null,
  runId: 'run_0000000000000001',
};
const agent: WorkItemActor = { kind: 'agent', userId: USER, agentLabel: 'claude-code' };
const person: WorkItemActor = { kind: 'human', userId: USER, agentLabel: null };

/** A client that finds one item and fails the test on anything else. */
function prismaWith(row: Row): { prisma: PrismaClient; findUnique: ReturnType<typeof vi.fn> } {
  const findUnique = vi.fn(async () => ({
    id: 'attention_000000000001',
    workspaceId: WORKSPACE,
    recipientId: USER,
    system: false,
    workItem: null,
    aiRun: null,
    options: [{ id: 'yes', label: 'Ja' }],
    noteMode: 'OPTIONAL',
    ...row,
  }));
  const attentionItem = new Proxy(
    { findUnique },
    {
      get(target, property) {
        if (property === 'findUnique') return target.findUnique;
        throw new Error(`attentionItem.${String(property)} was reached`);
      },
    },
  );
  const prisma = new Proxy({} as PrismaClient, {
    get(_target, property) {
      if (property === 'attentionItem') return attentionItem;
      throw new Error(`the database was reached (${String(property)}) past the item`);
    },
  });
  return { prisma, findUnique };
}

function untouched<T>(name: string): T {
  return new Proxy({} as object, {
    get(_target, property) {
      throw new Error(`${name}.${String(property)} was reached`);
    },
  }) as T;
}

function service(row: Row): AttentionService {
  const access = {
    findRole: vi.fn(async () => 'OWNER'),
    requireRole: vi.fn(async () => 'OWNER'),
  } as unknown as WorkspaceAccessService;
  return new AttentionService(
    prismaWith(row).prisma,
    access,
    untouched<RealtimeService>('realtime'),
    untouched<WorkItemsService>('workItems'),
    untouched<WorkItemQuestionsService>('questions'),
    untouched<AttentionCarryOnService>('carrying'),
    untouched<CallApprovalsService>('calls'),
  );
}

function answer(row: Row, actor: WorkItemActor, via: AnswerPath = 'browser') {
  return service(row).resolve({
    attentionItemId: 'attention_000000000001',
    actor,
    via,
    request: { optionId: 'yes' },
    correlationId: 'c',
  });
}

describe('who may answer an approval (issue #211)', () => {
  for (const [name, row] of Object.entries(approvals)) {
    it(`refuses ${name} to a run and to an agent, before anything changes`, async () => {
      for (const actor of [run, agent]) {
        await expect(answer(row, actor)).rejects.toMatchObject({
          code: 'attention_human_only',
          status: 403,
        });
      }
    });

    it(`lets a person answer ${name} at the browser or with a messenger button`, async () => {
      // Settled, so the answer stops at the next check, which is past the gate.
      for (const via of ['browser', 'approval_button'] as const) {
        await expect(answer({ ...row, status: 'RESOLVED' }, person, via)).rejects.toMatchObject({
          code: 'attention_item_settled',
        });
      }
    });

    it(`refuses ${name} to a person's own token, which an agent can hold too (issue #425)`, async () => {
      await expect(answer(row, person, 'credential')).rejects.toMatchObject({
        code: 'attention_human_only',
        status: 403,
      });
    });
  }

  it('refuses a run even an approval that is already settled: the gate comes first', async () => {
    await expect(
      answer({ ...approvals['an approval']!, status: 'RESOLVED' }, run),
    ).rejects.toMatchObject({ code: 'attention_human_only' });
  });

  it('leaves a question to whoever may answer it, a run included', async () => {
    for (const actor of [run, agent, person]) {
      await expect(
        answer({ ...question, status: 'RESOLVED' }, actor, 'credential'),
      ).rejects.toMatchObject({ code: 'attention_item_settled' });
    }
  });

  it('draws the line on the row the same way as on the wire', () => {
    for (const row of Object.values(approvals)) {
      expect(isApprovalRow(row as Parameters<typeof isApprovalRow>[0])).toBe(true);
    }
    for (const kind of ['DECISION', 'INFORMATION', 'REVIEW', 'BLOCKED', 'RUN_FAILED', 'CONFLICT']) {
      expect(isApprovalRow({ ...question, kind } as Parameters<typeof isApprovalRow>[0])).toBe(
        false,
      );
    }
  });
});

describe('a typed message in the chat (issue #211)', () => {
  it('lets go of every approval the chat waits on and settles only its questions', async () => {
    const waiting = [
      { id: 'question', ...question },
      { id: 'approval', ...approvals['an approval']! },
      { id: 'proposal', ...approvals['a review bound to a proposal']!, kind: 'APPROVAL' },
    ];
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const updateManyAndReturn = vi.fn(async () => [{ id: 'question' }]);
    const tx = {
      attentionItem: {
        findMany: vi.fn(async () => waiting),
        updateMany,
        updateManyAndReturn,
      },
    } as unknown as PrismaTransactionClient;

    const moved = await supersedeChatQuestions(tx, 'conversation_000000001', person);

    expect(moved).toEqual({ settled: ['question'], released: ['approval', 'proposal'] });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['approval', 'proposal'] }, status: 'OPEN' },
      data: { blocking: false },
    });
    const settledWhere = (updateManyAndReturn.mock.calls[0] as unknown as [{ where: unknown }])[0]
      .where;
    expect(settledWhere).toMatchObject({ id: { in: ['question'] }, status: 'OPEN' });
  });
});
