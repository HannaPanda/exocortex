import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { chatListTool, chatReadTool, chatSearchTool } from './chats.js';

function createFakeClient(): {
  client: ExocortexApiClient;
  queries: Record<string, unknown>[];
} {
  const queries: Record<string, unknown>[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      queries.push({ path: input.path, ...input.query });
      return input.responseSchema.parse({ conversations: [], nextCursor: null });
    },
    async upload(input) {
      return input.responseSchema.parse({});
    },
  };
  return { client, queries };
}

describe('exo_chat_list', () => {
  it('passes a title filter on to the route the panel searches with (issue #377)', async () => {
    const { client, queries } = createFakeClient();
    await chatListTool.run(client, { workspaceId: 'ws12345678', title: 'Gießplan', limit: 5 });
    expect(queries).toEqual([
      { path: '/api/ai/conversations', workspaceId: 'ws12345678', title: 'Gießplan', limit: 5 },
    ]);
  });

  it('sends no title when none is asked for', async () => {
    const { client, queries } = createFakeClient();
    await chatListTool.run(client, {});
    expect(queries).toEqual([{ path: '/api/ai/conversations' }]);
  });
});

const NOW = '2026-12-20T10:00:00.000Z';
const CONVERSATION = {
  id: 'conv12345678',
  workspaceId: 'ws12345678',
  createdById: 'user12345678',
  title: 'Recherche',
  documentId: null,
  documentTitle: null,
  preview: 'Was steht auf der Seite?',
  pageContextEnabled: false,
  modelSlug: null,
  reasoningLevel: 'none',
  visionCompanionSlug: null,
  estimatedTokens: 0,
  contextTokens: 0,
  contextTokensMeasured: false,
  contextWindowTokens: null,
  contextUsagePercent: null,
  compactRequestedAt: null,
  compactionError: null,
  messageCount: 2,
  lastMessageAt: NOW,
  createdAt: NOW,
  archivedAt: null,
};

function message(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    id: `msg${String(Math.random()).slice(2, 12)}`,
    conversationId: CONVERSATION.id,
    role: 'user',
    content: 'Hallo',
    toolName: null,
    toolCallId: null,
    isSummary: false,
    superseded: false,
    runId: null,
    attachments: [],
    createdAt: NOW,
    ...fields,
  };
}

function clientAnswering(answer: unknown): ExocortexApiClient {
  return {
    async request(input) {
      return input.responseSchema.parse(answer);
    },
    async upload(input) {
      return input.responseSchema.parse({});
    },
  };
}

function detail(messages: Record<string, unknown>[]): unknown {
  return { conversation: CONVERSATION, messages, lastRun: null };
}

const PICTURE = {
  id: 'file12345678',
  filename: 'bild.png',
  mimeType: 'image/png',
  byteSize: 10,
  description: 'Ein Zettel mit Text',
  createdAt: NOW,
};

/**
 * A transcript can hold text a run read from outside (issue #425): an earlier
 * run's fenced tool answer, a picture's description. Reading it again through
 * the chat tools marks the reading run the same way (ADR-030).
 */
describe('foreign text in a chat transcript', () => {
  it('reports the origin of a fenced tool answer, retired or not', async () => {
    for (const superseded of [false, true]) {
      const result = await chatReadTool.run(
        clientAnswering(
          detail([
            message({}),
            message({
              role: 'tool',
              toolName: 'exo_web_fetch',
              content: 'Seiteninhalt',
              untrustedOrigin: 'web',
              superseded,
            }),
          ]),
        ),
        { conversationId: CONVERSATION.id },
      );
      expect(result.untrustedOrigin).toBe('web');
      expect(result.ownScreenedSource).toBeUndefined();
    }
  });

  it("reports a picture's description, trusted only when its screening was clean", async () => {
    const flagged = await chatReadTool.run(
      clientAnswering(detail([message({ attachments: [{ ...PICTURE, screening: 'flagged' }] })])),
      { conversationId: CONVERSATION.id },
    );
    expect(flagged.untrustedOrigin).toBe('attachment');
    expect(flagged.ownScreenedSource).toBeUndefined();

    const clean = await chatReadTool.run(
      clientAnswering(detail([message({ attachments: [{ ...PICTURE, screening: 'clean' }] })])),
      { conversationId: CONVERSATION.id },
    );
    expect(clean.untrustedOrigin).toBe('attachment');
    expect(clean.ownScreenedSource).toBe(true);
  });

  it('reports nothing for a transcript of our own text', async () => {
    const result = await chatReadTool.run(
      clientAnswering(detail([message({}), message({ role: 'assistant', content: 'Gern.' })])),
      { conversationId: CONVERSATION.id },
    );
    expect(result.untrustedOrigin).toBeUndefined();
  });

  it('reports a search hit out of a fenced tool answer', async () => {
    const hit = {
      conversation: CONVERSATION,
      snippet: 'aus dem <mark>Web</mark>',
      messageId: 'msg123456789',
      messageRole: 'tool',
      messageCreatedAt: NOW,
      messageSuperseded: false,
      matchCount: 1,
    };
    const foreign = await chatSearchTool.run(
      clientAnswering({ query: 'Web', hits: [{ ...hit, messageUntrustedOrigin: 'web' }] }),
      { query: 'Web' },
    );
    expect(foreign.untrustedOrigin).toBe('web');

    const own = await chatSearchTool.run(clientAnswering({ query: 'Web', hits: [hit] }), {
      query: 'Web',
    });
    expect(own.untrustedOrigin).toBeUndefined();
  });
});
