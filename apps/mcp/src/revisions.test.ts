import { EventEmitter } from 'node:events';

import { Client, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';

import { type Logger } from '@exocortex/logger';
import {
  type ExocortexApiClient,
  ResourceSubscriptions,
  WriteConfirmationGate,
} from '@exocortex/mcp-tools';

import { type McpEnv } from './env.js';
import { createListenChannel } from './listen.js';
import { createRequestHandler } from './server.js';
import { createStdioServer } from './stdio.js';

/** Both protocol eras over stdio, driven by the official client (issue #444). */

const PAGE_URI = 'exocortex://page/doc_1';

function start(): { transport: Transport; changed: (uris: string[]) => void; feeds: () => number } {
  const input = new EventEmitter();
  let feeds = 0;
  const transport: Transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => {
      input.emit('data', `${JSON.stringify(message)}\n`);
    },
  };
  const write = (message: unknown): void => {
    // Through text, as the real pipe does it.
    transport.onmessage?.(JSON.parse(JSON.stringify(message)) as JSONRPCMessage);
  };
  const listen = createListenChannel({ write, onResources: () => (feeds += 1) });
  const api: ExocortexApiClient = {
    request: async (request) => request.responseSchema.parse({ workspaces: [] }),
    upload: async (request) => request.responseSchema.parse({}),
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  createStdioServer(
    createRequestHandler({
      client: api,
      gate: new WriteConfirmationGate(),
      env: { EXOCORTEX_REQUIRE_WRITE_CONFIRMATION: false } as McpEnv,
      logger: logger as unknown as Logger,
      agentSessionId: 'stdio-test',
      subscriptions: new ResourceSubscriptions(),
      listen,
    }),
    {
      input: {
        setEncoding: () => undefined,
        on: (event, listener) => input.on(event, listener as (...args: unknown[]) => void),
      },
      write,
      onEnd: () => undefined,
    },
  ).start();
  return { transport, changed: listen.changed, feeds: () => feeds };
}

describe.each([
  ['auto', '2026-07-28'],
  ['legacy', '2025-06-18'],
] as const)('the official client over stdio, mode %s', (mode, version) => {
  it('negotiates, lists and calls', async () => {
    const client = new Client(
      { name: 'probe', version: '1.0.0' },
      { versionNegotiation: { mode } },
    );
    await client.connect(start().transport);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect((await client.listTools()).tools.length).toBeGreaterThan(100);
    const answer = await client.callTool({ name: 'exo_list_workspaces', arguments: {} });
    expect(JSON.stringify(answer.content)).toContain('Keine Workspaces');
  });
});

describe('subscriptions/listen over stdio', () => {
  it('names its subscription, promises only pages and stops when cancelled', async () => {
    const { transport, changed, feeds } = start();
    const client = new Client(
      { name: 'probe', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    );
    const heard: string[] = [];
    client.setNotificationHandler('notifications/resources/updated', (message) => {
      heard.push(message.params.uri);
    });
    await client.connect(transport);
    const subscription = await client.listen({
      toolsListChanged: true,
      resourceSubscriptions: [PAGE_URI],
    });
    // The catalogue of a subprocess is the code it was started with.
    expect(subscription.honoredFilter).toEqual({ resourceSubscriptions: [PAGE_URI] });
    expect(feeds()).toBe(1);
    changed([PAGE_URI, 'exocortex://page/other']);
    await vi.waitFor(() => {
      expect(heard).toEqual([PAGE_URI]);
    });
    await subscription.close();
    changed([PAGE_URI]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heard).toHaveLength(1);
  });
});
