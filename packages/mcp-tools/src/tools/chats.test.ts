import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { chatListTool } from './chats.js';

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
