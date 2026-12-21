import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';
import { selectToolDomains } from '../domains.js';

import { CALL_APPROVAL_TOOL_NAME } from '@exocortex/contracts';

import { chatAskTool, chatCallApprovalTool } from './chat-questions.js';

interface RecordedCall {
  method: string;
  path: string;
  body?: unknown;
}

function createFakeClient(response: unknown): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({ method: input.method, path: input.path, body: input.body });
      return input.responseSchema.parse(response);
    },
    async upload(input) {
      return input.responseSchema.parse(response);
    },
  };
  return { client, calls };
}

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att12345678',
    workspaceId: 'ws12345678',
    workspaceName: 'Second Brain',
    kind: 'decision',
    status: 'open',
    title: 'Welche Variante?',
    reason: null,
    urgency: 'normal',
    recipientId: 'user1234567',
    raisedBy: { kind: 'assistant', userId: 'user1234567', name: 'Johanna' },
    agentLabel: null,
    system: false,
    workItem: null,
    run: { id: 'run12345678', conversationId: 'conv1234567', errorCode: null },
    options: [
      { id: '1', label: 'Kurz' },
      { id: '2', label: 'Ausführlich' },
    ],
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
    createdAt: '2026-11-28T10:00:00.000Z',
    ...overrides,
  };
}

describe('exo_chat_ask (issue #275)', () => {
  it('asks a decision with numbered options and a free answer, and pauses the run', async () => {
    const { client, calls } = createFakeClient({ attentionItem: item() });
    const result = await chatAskTool.run(client, {
      workspaceId: 'ws12345678',
      question: 'Welche Variante?',
      options: ['Kurz', 'Ausführlich', 'Kurz'],
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/workspaces/ws12345678/attention',
      body: {
        kind: 'decision',
        title: 'Welche Variante?',
        noteMode: 'optional',
        options: [
          { id: '1', label: 'Kurz' },
          { id: '2', label: 'Ausführlich' },
        ],
      },
    });
    expect(result.pausesRun).toBe(true);
    expect(result.text).toContain('nächste Nachricht');
  });

  it('asks for words when it offers no options', async () => {
    const { client, calls } = createFakeClient({
      attentionItem: item({ kind: 'information', options: [], noteMode: 'required' }),
    });
    await chatAskTool.run(client, { workspaceId: 'ws12345678', question: 'Wie heißt er?' });
    expect(calls[0]?.body).toEqual({
      kind: 'information',
      title: 'Wie heißt er?',
      noteMode: 'required',
    });
  });

  it('goes on when the question waits nowhere, as outside a chat', async () => {
    const { client } = createFakeClient({ attentionItem: item({ blocking: false, run: null }) });
    const result = await chatAskTool.run(client, {
      workspaceId: 'ws12345678',
      question: 'Welche Variante?',
      options: ['Kurz', 'Ausführlich'],
    });
    expect(result.pausesRun).toBe(false);
    expect(result.text).toContain('Wartet auf dich');
  });

  it('is offered to every run, because a run decides by itself to ask', () => {
    expect(chatAskTool.domain).toBe('core');
    expect(selectToolDomains({ text: 'Fass die Seite zusammen' })).toContain('core');
    expect(chatAskTool.surfaces).toEqual(['ai']);
  });

  it('lays a refused call before the person only by its number (issue #427)', async () => {
    // The loop matches on the contract's name; the gates read the literal.
    expect(chatCallApprovalTool.name).toBe(CALL_APPROVAL_TOOL_NAME);
    expect(chatCallApprovalTool.surfaces).toEqual(['ai']);
    expect(chatCallApprovalTool.domain).toBe('core');
    expect(chatCallApprovalTool.writeClass).toBe('proposal');
    expect(chatCallApprovalTool.jsonSchema).toMatchObject({ properties: { call: {} } });
    expect(
      Object.keys((chatCallApprovalTool.jsonSchema as { properties: object }).properties),
    ).toEqual(['call']);
    // Outside the built-in loop it does nothing at all.
    const { client, calls } = createFakeClient({});
    const result = await chatCallApprovalTool.run(client, { call: 3 });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});
