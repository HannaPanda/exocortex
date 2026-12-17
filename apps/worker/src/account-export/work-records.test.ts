import { describe, expect, it } from 'vitest';

import { type ExportAccess } from './personal-records';
import {
  agentProfileRecord,
  attentionItemRecord,
  automationRecord,
  changesetRecord,
  evalCaseRecord,
  evalReviewRecord,
  workflowRecord,
  workflowRunRecord,
  workItemRecord,
  type WorkItemRow,
} from './work-records';

/**
 * Delegated work in a personal data export (issue #150, stage 4): what the
 * person wrote comes along, what somebody else wrote is counted at most, and
 * no secret of a rule reaches the archive.
 */

const at = new Date('2026-12-01T10:00:00.000Z');
const SECRET = 'SECRET-VALUE-THAT-MUST-NOT-APPEAR';
const FOREIGN = 'Text, den jemand anders geschrieben hat';
const serialised = (value: unknown): string => JSON.stringify(value);

const me = 'u-me';
const access: ExportAccess = { workspaces: new Set(['w-member']), sharedPages: new Set() };

function workItem(overrides: Partial<WorkItemRow> = {}): WorkItemRow {
  return {
    id: 'wi1',
    workspaceId: 'w-member',
    title: 'Bericht schreiben',
    goal: 'Ein Bericht über das Quartal',
    status: 'IN_PROGRESS',
    statusReason: null,
    priority: 'NORMAL',
    requesterKind: 'HUMAN',
    requesterId: me,
    assigneeKind: 'HUMAN',
    assigneeId: 'u-other',
    acceptanceCriteria: [{ text: 'Zahlen stimmen', met: false }],
    result: 'Ergebnis der anderen Person',
    budgetMicroUsd: null,
    dueAt: null,
    writeMode: null,
    parentId: null,
    createdAt: at,
    updatedAt: at,
    closedAt: null,
    events: [
      { kind: 'NOTE', actorId: me, note: 'Meine Notiz', createdAt: at },
      { kind: 'NOTE', actorId: 'u-other', note: FOREIGN, createdAt: at },
      { kind: 'STATUS_CHANGED', actorId: null, note: null, createdAt: at },
    ],
    checkpoints: [
      {
        id: 'c1',
        trigger: 'MANUAL',
        authorId: 'u-other',
        system: false,
        summary: FOREIGN,
        state: { next: FOREIGN },
        provider: null,
        model: null,
        createdAt: at,
      },
      {
        id: 'c2',
        trigger: 'MANUAL',
        authorId: me,
        system: false,
        summary: 'Mein Stand',
        state: { next: 'Weiter' },
        provider: null,
        model: null,
        createdAt: at,
      },
    ],
    refs: [{ documentId: 'd1', role: 'RESULT' }],
    ...overrides,
  };
}

describe('work items', () => {
  it('keep the person’s own notes and working states and count everybody else’s', () => {
    const record = workItemRecord(workItem(), me, access);
    expect(record).toMatchObject({
      roles: ['requester'],
      title: 'Bericht schreiben',
      yourHistory: [{ kind: 'note', note: 'Meine Notiz' }],
      otherHistoryEntries: 2,
      yourCheckpoints: [{ id: 'c2', summary: 'Mein Stand' }],
      otherCheckpoints: 1,
      requester: { kind: 'human', id: me },
      assignee: { kind: 'human', id: 'u-other' },
    });
    expect(serialised(record)).not.toContain(FOREIGN);
  });

  it('keep the requester’s words but not the assignee’s result in a workspace the person left', () => {
    const record = workItemRecord(workItem({ workspaceId: 'w-left' }), me, access);
    expect(record).toMatchObject({
      title: 'Bericht schreiben',
      goal: 'Ein Bericht über das Quartal',
      result: null,
      withheld: 'no_current_access',
    });
    expect(serialised(record)).not.toContain('Ergebnis der anderen Person');
  });

  it('keep the assignee’s result but not the requester’s words in a workspace the person left', () => {
    const record = workItemRecord(
      workItem({
        workspaceId: 'w-left',
        requesterId: 'u-other',
        assigneeId: me,
        result: 'Mein Ergebnis',
        title: FOREIGN,
        goal: FOREIGN,
        acceptanceCriteria: [{ text: FOREIGN, met: true }],
      }),
      me,
      access,
    );
    expect(record).toMatchObject({ roles: ['assignee'], result: 'Mein Ergebnis', title: null });
    expect(serialised(record)).not.toContain(FOREIGN);
  });
});

describe('attention items', () => {
  const row = {
    id: 'a1',
    workspaceId: 'w-left',
    kind: 'DECISION',
    status: 'RESOLVED',
    title: 'Welche Variante?',
    reason: FOREIGN,
    urgency: 'NORMAL',
    recipientId: me,
    raisedByKind: 'AGENT',
    raisedById: 'u-agent',
    system: false,
    workItemId: 'wi1',
    options: [{ id: 'a', label: 'A' }],
    blocking: true,
    context: FOREIGN,
    action: null,
    settledAt: at,
    settledByKind: 'HUMAN',
    settledById: 'u-other',
    resolution: { optionId: 'a', note: FOREIGN },
    createdAt: at,
  };

  it('never carry somebody else’s answer, and withhold a question from a workspace the person left', () => {
    const record = attentionItemRecord(row, me, access);
    expect(record).toMatchObject({
      roles: ['recipient'],
      title: null,
      resolution: null,
      settledBy: { kind: 'human', id: 'u-other' },
      withheld: 'no_current_access',
    });
    expect(serialised(record)).not.toContain(FOREIGN);
  });

  it('carry the person’s own question and answer', () => {
    const record = attentionItemRecord(
      {
        ...row,
        raisedById: me,
        raisedByKind: 'HUMAN',
        settledById: me,
        reason: 'Mein Grund',
        context: null,
        resolution: { optionId: 'a', note: 'Meine Antwort' },
      },
      me,
      access,
    );
    expect(record).toMatchObject({
      roles: ['raised', 'recipient', 'answered'],
      title: 'Welche Variante?',
      reason: 'Mein Grund',
      resolution: { optionId: 'a', note: 'Meine Antwort' },
    });
  });
});

describe('changesets', () => {
  const change = (overrides: Record<string, unknown>) => ({
    id: 'ch1',
    position: 0,
    kind: 'PAGE_WRITE',
    documentId: 'd1',
    title: 'Seite',
    request: { markdown: 'Vorgeschlagener Text' },
    message: null,
    status: 'APPLIED',
    decidedAt: at,
    decidedById: me,
    decisionNote: 'Passt',
    ...overrides,
  });

  it('carry what the person proposed, never the stored diff', () => {
    const record = changesetRecord(
      {
        id: 'cs1',
        workspaceId: 'w-member',
        title: 'Vorschlag',
        message: 'Bitte ansehen',
        status: 'APPLIED',
        proposerKind: 'HUMAN',
        proposedById: me,
        workItemId: null,
        createdAt: at,
        submittedAt: at,
        closedAt: at,
        changes: [{ ...change({}), ...{ diff: { before: FOREIGN } } }],
      } as Parameters<typeof changesetRecord>[0],
      me,
      access,
    );
    expect(record).toMatchObject({
      role: 'proposer',
      changes: [{ request: { markdown: 'Vorgeschlagener Text' }, decisionNote: 'Passt' }],
    });
    expect(serialised(record)).not.toContain(FOREIGN);
  });

  it('carry only the person’s own decisions on somebody else’s proposal', () => {
    const record = changesetRecord(
      {
        id: 'cs1',
        workspaceId: 'w-left',
        title: FOREIGN,
        message: FOREIGN,
        status: 'APPLIED',
        proposerKind: 'AGENT',
        proposedById: 'u-agent',
        workItemId: null,
        createdAt: at,
        submittedAt: at,
        closedAt: at,
        changes: [
          change({ request: { markdown: FOREIGN }, title: FOREIGN }),
          change({ id: 'ch2', decidedById: 'u-other', decisionNote: FOREIGN }),
        ],
      },
      me,
      access,
    );
    expect(record).toMatchObject({ role: 'decider', changeCount: 2, title: null });
    expect(record.changes).toHaveLength(1);
    expect(serialised(record)).not.toContain(FOREIGN);
  });
});

describe('automations', () => {
  it('never carry the signing secret or the webhook path', () => {
    const record = automationRecord({
      id: 'r1',
      workspaceId: 'w-member',
      name: 'Melden',
      enabled: true,
      scope: 'WORKSPACE',
      scopeDocumentId: null,
      triggers: ['DOCUMENT_CREATED'],
      debounceSeconds: 60,
      scheduleKind: null,
      scheduleAt: null,
      scheduleTime: null,
      scheduleWeekday: null,
      scheduleDayOfMonth: null,
      scheduleCron: null,
      scheduleTimeZone: null,
      nextRunAt: null,
      action: 'WEBHOOK',
      webhookUrl: `https://hooks.example.org/services/${SECRET}`,
      secretCiphertext: SECRET,
      prompt: null,
      modelSlug: null,
      output: 'COMMENT',
      mailSubject: null,
      agentProfileId: null,
      startWorkItemRun: false,
      consecutiveFailures: 0,
      disabledReason: null,
      disabledAt: null,
      lastTriggeredAt: null,
      createdAt: at,
      updatedAt: at,
      ...{ secretIv: SECRET, secretAuthTag: SECRET },
    } as Parameters<typeof automationRecord>[0]);
    expect(record).toMatchObject({
      action: 'webhook',
      webhookHost: 'hooks.example.org',
      hasSigningSecret: true,
      triggers: ['document_created'],
    });
    expect(serialised(record)).not.toContain(SECRET);
  });
});

describe('workflows', () => {
  it('carry a graph only where the person wrote it', () => {
    const record = workflowRecord(
      {
        id: 'wf1',
        workspaceId: 'w-member',
        name: 'Ablauf',
        description: null,
        draftGraph: { nodes: [FOREIGN] },
        draftRevision: 3,
        enabled: false,
        enabledById: null,
        createdById: me,
        draftAuthorKind: 'AGENT',
        draftAuthorId: 'u-agent',
        draftAuthoredAt: at,
        createdAt: at,
        updatedAt: at,
        versions: [
          {
            id: 'v1',
            version: 1,
            graph: { nodes: ['meins'] },
            publishedById: me,
            publishedAt: at,
            draftAuthorId: me,
          },
          {
            id: 'v2',
            version: 2,
            graph: { nodes: [FOREIGN] },
            publishedById: me,
            publishedAt: at,
            draftAuthorId: 'u-agent',
          },
        ],
      },
      me,
      access,
    );
    expect(record).toMatchObject({
      roles: ['creator'],
      draftGraph: null,
      versions: [
        { version: 1, writtenByYou: true, graph: { nodes: ['meins'] } },
        { version: 2, writtenByYou: false, publishedByYou: true, graph: null },
      ],
    });
    expect(serialised(record)).not.toContain(FOREIGN);
  });

  it('name a run the person started by its numbers', () => {
    const record = workflowRunRecord({
      id: 'run1',
      workflowId: 'wf1',
      workspaceId: 'w-member',
      status: 'SUCCEEDED',
      origin: 'MANUAL',
      spentMicroUsd: 120,
      errorCode: null,
      createdAt: at,
      startedAt: at,
      finishedAt: at,
      ...{ input: { text: FOREIGN }, summary: FOREIGN },
    } as Parameters<typeof workflowRunRecord>[0]);
    expect(record).toMatchObject({ status: 'succeeded', origin: 'manual', spentMicroUsd: 120 });
    expect(serialised(record)).not.toContain(FOREIGN);
  });
});

describe('agent profiles and evals', () => {
  it('carry the instructions and checks the person wrote', () => {
    expect(
      agentProfileRecord({
        id: 'p1',
        workspaceId: 'w-member',
        name: 'Vorsichtig',
        description: null,
        instructions: 'Frag vor jeder Änderung.',
        modelSlug: null,
        writeMode: 'PROPOSE',
        approvalPolicy: 'NONE',
        toolDomains: null,
        budgetMicroUsdPerRun: null,
        budgetMicroUsdPerTask: null,
        isDefault: false,
        createdAt: at,
        updatedAt: at,
      }),
    ).toMatchObject({ instructions: 'Frag vor jeder Änderung.', writeMode: 'propose' });
    expect(
      evalCaseRecord({
        id: 'e1',
        workspaceId: 'w-member',
        name: 'Zusammenfassung',
        description: null,
        suite: null,
        prompt: 'Fasse zusammen',
        replayMode: 'READ_ONLY',
        criteria: [],
        invariants: [],
        expectedOutcome: null,
        createdAt: at,
        updatedAt: at,
        ...{ fixture: { pages: [FOREIGN] } },
      } as Parameters<typeof evalCaseRecord>[0]),
    ).not.toHaveProperty('fixture');
  });

  it('carry the person’s review, not the answer reviewed', () => {
    const record = evalReviewRecord({
      id: 'att1',
      evalRunId: 'er1',
      workspaceId: 'w-member',
      caseId: 'e1',
      reviewVerdict: 'PASS',
      reviewScore: 4,
      reviewNote: 'Gut',
      reviewedAt: at,
      ...{ answer: FOREIGN },
    } as Parameters<typeof evalReviewRecord>[0]);
    expect(record).toMatchObject({ verdict: 'pass', note: 'Gut' });
    expect(serialised(record)).not.toContain(FOREIGN);
  });
});
