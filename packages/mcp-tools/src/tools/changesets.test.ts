import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { changesetSubmitTool } from './changesets.js';

interface RecordedCall {
  method: string;
  path: string;
}

/** Answers by path: the submit route, then the attention item it raised. */
function createFakeClient(responses: Record<string, unknown>): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({ method: input.method, path: input.path });
      return input.responseSchema.parse(responses[input.path]);
    },
    async upload() {
      throw new Error('not used');
    },
  };
  return { client, calls };
}

function changeset(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cs123456789',
    workspaceId: 'ws12345678',
    title: 'Gliederung straffen',
    message: null,
    status: 'ready',
    proposedBy: { kind: 'assistant', userId: 'user1234567', name: null },
    agentLabel: null,
    workItem: null,
    runId: 'run12345678',
    revisesId: null,
    attentionItemId: 'att12345678',
    counts: { total: 1, pending: 1, applied: 0, rejected: 0, stale: 0 },
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
    submittedAt: '2026-12-12T10:00:00.000Z',
    closedAt: null,
    changes: [],
    revisionIds: [],
    ...overrides,
  };
}

function approval(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att12345678',
    workspaceId: 'ws12345678',
    workspaceName: 'Second Brain',
    kind: 'approval',
    status: 'open',
    title: 'Gliederung straffen',
    reason: null,
    urgency: 'normal',
    recipientId: 'user1234567',
    raisedBy: { kind: 'assistant', userId: 'user1234567', name: 'Johanna' },
    agentLabel: null,
    system: false,
    workItem: null,
    run: { id: 'run12345678', conversationId: 'conv1234567', errorCode: null },
    options: [],
    noteMode: 'optional',
    blocking: true,
    context: null,
    action: null,
    workState: null,
    subject: null,
    call: null,
    changeset: null,
    workflow: null,
    settledAt: null,
    settledBy: null,
    resolution: null,
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  };
}

const SUBMIT = '/api/changesets/cs123456789/submit';
const ITEM = '/api/attention/att12345678';

describe('exo_changeset_submit in a chat (issue #400)', () => {
  it('pauses the run when the chat now waits on the approval', async () => {
    const { client, calls } = createFakeClient({
      [SUBMIT]: { changeset: changeset() },
      [ITEM]: { attentionItem: approval() },
    });
    const result = await changesetSubmitTool.run(client, { changesetId: 'cs123456789' });
    expect(result.pausesRun).toBe(true);
    expect(result.text).toContain('nächste Nachricht');
    expect(calls.map((call) => call.path)).toEqual([SUBMIT, ITEM]);
  });

  it('goes on when the approval holds nothing', async () => {
    const { client } = createFakeClient({
      [SUBMIT]: { changeset: changeset() },
      [ITEM]: { attentionItem: approval({ blocking: false }) },
    });
    const result = await changesetSubmitTool.run(client, { changesetId: 'cs123456789' });
    expect(result.pausesRun).toBe(false);
    expect(result.text).toContain('exo_changeset_get');
  });

  it('asks nothing more when handed in without waiting', async () => {
    const { client, calls } = createFakeClient({ [SUBMIT]: { changeset: changeset() } });
    const result = await changesetSubmitTool.run(client, {
      changesetId: 'cs123456789',
      review: false,
    });
    expect(result.pausesRun).toBe(false);
    expect(calls.map((call) => call.path)).toEqual([SUBMIT]);
  });

  it('asks nothing more for a review on a work item, which pauses by itself', async () => {
    const { client, calls } = createFakeClient({
      [SUBMIT]: {
        changeset: changeset({
          workItem: { id: 'wi123456789', title: 'Auftrag', status: 'review' },
        }),
      },
    });
    const result = await changesetSubmitTool.run(client, { changesetId: 'cs123456789' });
    expect(result.pausesRun).toBe(true);
    expect(result.text).toContain('Prüfung');
    expect(calls.map((call) => call.path)).toEqual([SUBMIT]);
  });

  it('asks nothing more for a proposal that raised no item', async () => {
    const { client, calls } = createFakeClient({
      [SUBMIT]: { changeset: changeset({ attentionItemId: null }) },
    });
    const result = await changesetSubmitTool.run(client, { changesetId: 'cs123456789' });
    expect(result.pausesRun).toBe(false);
    expect(calls).toHaveLength(1);
  });
});
