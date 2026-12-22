import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { type ApplicationEvent, type ToolUsageCall } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { type SettingsService } from '../platform/settings.service';
import { type ToolUsageService } from '../tool-usage/tool-usage.service';

import { McpController } from './mcp.controller';
import { type McpCaller, McpService } from './mcp.service';
import { McpModernService } from './mcp-modern.service';
import { McpStreamsService } from './mcp-streams.service';
import { type ToolListLedger } from './tool-list-ledger';
import { type SessionStore } from './work-session';

/**
 * Both protocol eras against the official client (issue #444, ADR-150).
 *
 * The real controller, services and dispatcher behind a loopback socket; what
 * is replaced is Redis, the database and the REST API the tools call. The
 * client is the SDK's own, so what passes here is what a client on the
 * network does and not what this repository thinks it does.
 */

const logger = createLogger({ name: 'mcp-revisions-test', level: 'silent' });
const WORKSPACE_ID = 'ws_1';
const PAGE_URI = 'exocortex://page/doc_1';

class MemoryLedger implements ToolListLedger {
  readonly entries = new Map<string, string>();
  async seen(userId: string, key: string): Promise<string | null> {
    return this.entries.get(`${userId} ${key}`) ?? null;
  }
  async remember(userId: string, key: string, fingerprint: string): Promise<void> {
    this.entries.set(`${userId} ${key}`, fingerprint);
  }
  async close(): Promise<void> {}
}

class MemorySessions implements SessionStore {
  readonly entries = new Map<string, string>();
  async touch(key: string): Promise<string | null> {
    return this.entries.get(key) ?? null;
  }
  async write(key: string, value: string, _ttl: number, onlyNew: boolean): Promise<boolean> {
    if (onlyNew && this.entries.has(key)) return false;
    this.entries.set(key, value);
    return true;
  }
  async close(): Promise<void> {}
}

const access = {
  findRole: async () => 'MEMBER' as const,
  findDisabledUserIds: async () => new Set<string>(),
};

let app: FastifyInstance;
let url: string;
let streams: McpStreamsService;
let ledger: MemoryLedger;
let counted: ToolUsageCall[];
/** What reached the REST API: method, path, journal headers. */
/** The one export of the stand-in REST API; `null` once it is out of reach. */
let job: Record<string, unknown> | null;
let calls: { route: string; session: string; label: string }[];
let clients: Client[];
let controller: McpController;

function caller(token: string): McpCaller {
  return {
    session: {
      userId: 'user_1',
      sessionId: `token:${token}`,
      email: 'someone@example.org',
      name: 'Someone',
      emailVerified: true,
      expiresAt: new Date('2999-01-01T00:00:00.000Z'),
    },
    kind: 'api_token',
    loopbackToken: token,
    askPerson: false,
    credentialId: token,
  };
}

/** A PDF export in one state, as the REST API answers it. */
function exportJob(status: string): Record<string, unknown> {
  const done = status === 'COMPLETED';
  return {
    id: 'renderjob1',
    workspaceId: 'workspace1',
    documentId: 'document1',
    documentTitle: 'Bericht',
    templateId: 'template1',
    templateName: 'Standard',
    renderer: 'LATEX_PDF',
    source: 'DOCUMENT',
    status,
    variables: {},
    inputHash: 'hash',
    stale: false,
    errorCode: status === 'FAILED' ? 'latex_failed' : null,
    error: status === 'FAILED' ? 'LaTeX ist gescheitert.' : null,
    logTail: null,
    attachmentId: done ? 'attachment1' : null,
    attachmentFilename: done ? 'bericht.pdf' : null,
    attachmentByteSize: done ? 1000 : null,
    createdAt: '2026-12-22T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    createdById: 'someuser1',
    createdByName: 'Someone',
  };
}

beforeEach(async () => {
  counted = [];
  calls = [];
  job = exportJob('PENDING');
  clients = [];
  ledger = new MemoryLedger();
  app = Fastify();
  // The REST API as the tools see it: empty, and it writes down who asked.
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/api/*',
    handler: async (request, reply) => {
      const path = request.url.split('?')[0] ?? '';
      calls.push({
        route: `${request.method} ${path}`,
        session: String(request.headers['x-exocortex-agent-session']),
        label: String(request.headers['x-exocortex-agent-client']),
      });
      if (path === '/api/workspaces') return { workspaces: [] };
      if (path === '/api/documents/document1/render')
        return { job, reused: job?.status === 'COMPLETED' };
      if (path.startsWith('/api/render/jobs/renderjob1') && job !== null) {
        if (!path.endsWith('/cancel')) return { job };
        if (job.status === 'COMPLETED') {
          return reply.status(409).send({ code: 'conflict', message: 'Already finished' });
        }
        job = { ...job, status: 'CANCELLED' };
        return { job };
      }
      return reply.status(404).send({ code: 'not_found', message: 'Nothing here' });
    },
  });

  const route = (
    method: 'GET' | 'POST',
    path: string,
    run: (c: McpController, request: FastifyRequest, reply: FastifyReply) => Promise<void>,
  ): void => {
    app.route({
      method,
      url: path,
      handler: async (request, reply) => {
        await run(controller, request, reply);
        return reply;
      },
    });
  };
  route('POST', '/api/mcp', (c, request, reply) => c.handleFull(request, reply));
  route('GET', '/api/mcp', (c, request, reply) => c.openStream(request, reply));
  route('POST', '/api/mcp/compact', (c, request, reply) => c.handleCompact(request, reply));
  route('POST', '/api/mcp/research', (c, request, reply) => c.handleResearch(request, reply));
  route('POST', '/api/mcp/memory', (c, request, reply) => c.handleMemory(request, reply));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  url = `http://127.0.0.1:${String(port)}/api/mcp`;

  const env = {
    API_PORT: port,
    APP_URL: 'https://example.org',
    REDIS_URL: 'redis://127.0.0.1:1',
  } as ApiEnv;
  streams = new McpStreamsService(access as unknown as WorkspaceAccessService, logger, env, ledger);
  const mcp = new McpService(
    {} as PrismaClient,
    env,
    logger,
    { getKey: async () => false } as unknown as SettingsService,
    streams,
    { record: (call: ToolUsageCall) => counted.push(call) } as unknown as ToolUsageService,
  );
  vi.spyOn(mcp, 'authenticate').mockImplementation(async (headers) => {
    const token = /^Bearer (.+)$/.exec(String(headers.authorization))?.[1];
    if (token === undefined) throw AppError.unauthenticated('MCP requires a bearer token');
    return caller(token);
  });
  const modern = new McpModernService(mcp, streams, logger, env, new MemorySessions());
  controller = new McpController(mcp, streams, modern, env, logger);
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await streams.onModuleDestroy();
  app.server.closeAllConnections();
  await app.close();
});

async function connect(
  mode: 'auto' | 'legacy',
  endpoint = '',
  token = 'token_1',
  name = 'probe',
): Promise<Client> {
  const client = new Client(
    { name, version: '1.0.0' },
    { versionNegotiation: { mode }, capabilities: {} },
  );
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}${endpoint}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

const textOf = (result: { content?: unknown }): string => JSON.stringify(result.content);

describe.each([
  ['auto', '2026-07-28'],
  ['legacy', '2025-06-18'],
] as const)('the official client, mode %s', (mode, version) => {
  it('negotiates, lists and calls a tool, counted once and in one session', async () => {
    const client = await connect(mode);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect(client.getServerCapabilities()).toMatchObject({
      tools: { listChanged: true },
      resources: { subscribe: true },
    });

    const { tools } = await client.listTools();
    expect(tools.some((tool) => tool.name === 'exo_page_read')).toBe(true);
    calls = [];
    await client.callTool({ name: 'exo_list_workspaces', arguments: {} });
    const answer = await client.callTool({ name: 'exo_list_workspaces', arguments: {} });
    expect(textOf(answer)).toContain('Keine Workspaces');
    expect(counted).toHaveLength(2);
    expect(new Set(calls.map((call) => call.session)).size).toBe(1);
  });

  it('asks twice before what nothing undoes', async () => {
    const client = await connect(mode);
    const call = {
      name: 'exo_page_delete',
      arguments: { documentId: 'clxxxxxxxxxxxxxxxxxxxxxxx' },
    };
    const deletions = (): number => calls.filter((c) => c.route.startsWith('DELETE')).length;
    expect(textOf(await client.callTool(call))).toContain('NICHT ausgeführt');
    expect(deletions()).toBe(0);
    await client.callTool(call);
    expect(deletions()).toBe(1);
  });

  it.each(['/compact', '/research', '/memory'])('serves %s', async (endpoint) => {
    const client = await connect(mode, endpoint);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(1);
    expect(client.getServerCapabilities()?.resources).toBeUndefined();
    if (endpoint === '/compact') {
      const found = await client.callTool({
        name: 'exo_tool_search',
        arguments: { query: 'Kalender' },
      });
      expect(textOf(found)).toContain('exo_calendar');
    }
  });

  it('refuses an unknown tool and an unreadable page', async () => {
    const client = await connect(mode);
    await expect(client.callTool({ name: 'exo_nothing', arguments: {} })).rejects.toThrow(
      'Unknown tool',
    );
    await expect(client.readResource({ uri: PAGE_URI })).rejects.toMatchObject({
      code: mode === 'auto' ? -32602 : -32002,
    });
  });
});

describe('the same endpoints in both eras', () => {
  it('lists the same tools', async () => {
    const [modern, legacy] = [
      await connect('auto', '/compact'),
      await connect('legacy', '/compact'),
    ];
    expect((await modern.listTools()).tools).toEqual((await legacy.listTools()).tools);
  });
});

describe('the working session of a client that names none', () => {
  it('is another one per credential and per client', async () => {
    const sessions: (string | undefined)[] = [];
    for (const [token, name] of [
      ['token_1', 'one'],
      ['token_1', 'one'],
      ['token_1', 'two'],
      ['token_2', 'one'],
    ] as const) {
      const client = await connect('auto', '', token, name);
      await client.callTool({ name: 'exo_list_workspaces', arguments: {} });
      sessions.push(calls.at(-1)?.session);
    }
    expect(sessions[0]).toBe(sessions[1]);
    expect(new Set(sessions).size).toBe(3);
    expect(calls.at(-1)?.label).toContain('one');
  });
});

const pageChanged = {
  type: 'document.content.replaced',
  workspaceId: WORKSPACE_ID,
  correlationId: 'test',
  emittedAt: '2026-12-22T10:00:00.000Z',
  payload: { documentId: 'doc_1' },
} as unknown as ApplicationEvent;

describe('subscriptions/listen', () => {
  async function updates(client: Client): Promise<string[]> {
    const heard: string[] = [];
    client.setNotificationHandler('notifications/resources/updated', (message) => {
      heard.push(message.params.uri);
    });
    return heard;
  }

  it('carries what was asked for and ends with the credential', async () => {
    const client = await connect('auto');
    const heard = await updates(client);
    const subscription = await client.listen({
      toolsListChanged: true,
      resourceSubscriptions: [PAGE_URI, 'file:///etc/passwd'],
    });
    expect(subscription.honoredFilter).toEqual({
      toolsListChanged: true,
      resourceSubscriptions: [PAGE_URI],
    });

    await streams.deliver(pageChanged);
    await vi.waitFor(() => {
      expect(heard).toEqual([PAGE_URI]);
    });

    const revoked = (credentialId: string): void => {
      streams.applyRevocation({
        userId: 'user_1',
        workspaceId: null,
        reason: 'api_token_revoked',
        credentialId,
        emittedAt: '2026-12-22T10:00:00.000Z',
        correlationId: 'test',
      });
    };
    revoked('token:other');
    await streams.deliver(pageChanged);
    await vi.waitFor(() => {
      expect(heard).toHaveLength(2);
    });
    revoked('token:token_1');
    // Dropped and not finished: a client may come back and be asked again.
    expect(await subscription.closed).toBe('remote');
  });

  it('says that the catalogue is old to a client that comes back after a deploy', async () => {
    const client = await connect('auto', '/compact');
    let changed = 0;
    client.setNotificationHandler('notifications/tools/list_changed', () => {
      changed += 1;
    });
    await client.listTools();
    await vi.waitFor(() => {
      expect(ledger.entries.size).toBe(1);
    });
    const first = await client.listen({
      toolsListChanged: true,
      resourceSubscriptions: [PAGE_URI],
    });
    expect(first.honoredFilter).toEqual({ toolsListChanged: true });
    await first.close();
    expect(changed).toBe(0);

    for (const key of ledger.entries.keys()) ledger.entries.set(key, 'fedcba9876543210');
    await client.listen({ toolsListChanged: true });
    await vi.waitFor(() => {
      expect(changed).toBe(1);
    });
  });
});

interface Refusal {
  what: string;
  method: string;
  params: Record<string, unknown>;
  headers?: Record<string, string>;
  status?: number;
  code: number;
}

interface Answer {
  id: number;
  result: Record<string, unknown>;
  error?: { code: number };
}

describe('the envelope of 2026-07-28', () => {
  const META = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
  };

  async function post(
    method: string,
    params: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: Answer; headers: Headers }> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer token_1',
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Answer,
      headers: response.headers,
    };
  }

  it('types, signs and dates a list and hands out no session id', async () => {
    const answer = await post('tools/list', { _meta: META });
    expect(answer.status).toBe(200);
    expect(answer.body.result).toMatchObject({
      resultType: 'complete',
      cacheScope: 'private',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'exocortex' } },
    });
    expect(answer.body.result.ttlMs).toBeGreaterThan(0);
    expect(answer.headers.get('mcp-session-id')).toBeNull();
  });

  const call = { _meta: META, name: 'exo_list_workspaces', arguments: {} };
  const versionKey = 'io.modelcontextprotocol/protocolVersion';
  it.each<Refusal>([
    {
      what: 'a missing capability field',
      method: 'ping',
      params: { _meta: { [versionKey]: '2026-07-28' } },
      code: -32602,
    },
    { what: 'no _meta at all', method: 'tools/list', params: {}, code: -32602 },
    {
      what: 'an unknown version',
      method: 'tools/list',
      params: { _meta: { ...META, [versionKey]: '1900-01-01' } },
      headers: { 'mcp-protocol-version': '1900-01-01' },
      code: -32022,
    },
    {
      what: 'a header with another version',
      method: 'tools/list',
      params: { _meta: META },
      headers: { 'mcp-protocol-version': '2025-06-18' },
      code: -32020,
    },
    {
      what: 'a header with another method',
      method: 'tools/list',
      params: { _meta: META },
      headers: { 'mcp-method': 'tools/call' },
      code: -32020,
    },
    {
      what: 'a header with another tool',
      method: 'tools/call',
      params: call,
      headers: { 'mcp-name': 'exo_page_delete' },
      code: -32020,
    },
    { what: 'a missing tool header', method: 'tools/call', params: call, code: -32020 },
    {
      what: 'a removed method',
      method: 'ping',
      params: { _meta: META },
      status: 404,
      code: -32601,
    },
    {
      what: 'a listen without a filter',
      method: 'subscriptions/listen',
      params: { _meta: META },
      code: -32602,
    },
  ])('refuses $what', async ({ method, params, headers, status, code }) => {
    const answer = await post(method, params, headers);
    expect([answer.status, answer.body.error?.code, answer.body.id]).toEqual([
      status ?? 400,
      code,
      7,
    ]);
    expect(calls).toEqual([]);
  });

  describe('a PDF export as a task (issue #446)', () => {
    const TASKS = { extensions: { 'io.modelcontextprotocol/tasks': {} } };
    const meta = { ...META, 'io.modelcontextprotocol/clientCapabilities': TASKS };
    const start = async (_meta: Record<string, unknown> = meta): Promise<Answer> =>
      (
        await post(
          'tools/call',
          {
            _meta,
            name: 'exo_render_start',
            arguments: { documentId: 'document1', templateId: 'template1' },
          },
          { 'mcp-name': 'exo_render_start' },
        )
      ).body;
    const ask = async (method: string, taskId = 'render:renderjob1'): Promise<Answer> =>
      (await post(method, { _meta: meta, taskId, inputResponses: {} }, { 'mcp-name': taskId }))
        .body;

    it('hands out a handle, says how far it is and ends with the ordinary answer', async () => {
      const discovered = await post('server/discover', { _meta: meta });
      expect(discovered.body.result.capabilities).toMatchObject(TASKS);

      expect((await start()).result).toMatchObject({
        resultType: 'task',
        taskId: 'render:renderjob1',
        status: 'working',
        ttlMs: null,
      });
      job = exportJob('RUNNING');
      expect((await ask('tasks/get')).result).toMatchObject({
        resultType: 'complete',
        status: 'working',
      });
      expect((await ask('tasks/update')).result).toMatchObject({ resultType: 'complete' });
      job = exportJob('COMPLETED');
      const done = (await ask('tasks/get')).result;
      expect(done).toMatchObject({ status: 'completed', result: { isError: false } });
      expect(JSON.stringify(done.result)).toContain('bericht.pdf');
      // One call, however often its state was asked.
      expect(counted.map((call) => call.tool)).toEqual(['exo_render_start']);
    });

    it('reports a build that failed as a result that is an error', async () => {
      job = exportJob('FAILED');
      const { result } = await ask('tasks/get');
      expect(result).toMatchObject({ status: 'completed', result: { isError: true } });
      expect(JSON.stringify(result.result)).toContain('LaTeX ist gescheitert');
    });

    it('cancels, and lets a cancel that came too late pass', async () => {
      expect((await ask('tasks/cancel')).error).toBeUndefined();
      expect((await ask('tasks/get')).result).toMatchObject({ status: 'cancelled' });
      job = exportJob('COMPLETED');
      expect((await ask('tasks/cancel')).error).toBeUndefined();
    });

    it('says nothing about a task out of reach or never made', async () => {
      job = null;
      const gone = await ask('tasks/get');
      expect(gone.error).toEqual({ code: -32602, message: 'Unknown task' });
      calls = [];
      expect((await ask('tasks/cancel', '../../api/me')).error).toEqual(gone.error);
      expect(calls).toEqual([]);
    });

    it('answers as ever without the extension, and for a PDF that is there', async () => {
      const plain = await start(META);
      expect(plain.result).toMatchObject({ resultType: 'complete', isError: false });
      expect(JSON.stringify(plain.result)).toContain('Bau eingereiht');
      job = exportJob('COMPLETED');
      expect((await start()).result).toMatchObject({ resultType: 'complete', isError: false });
    });

    it('refuses to announce tasks to a client that declared none', async () => {
      const filter = { notifications: { taskIds: ['render:renderjob1'] } };
      const answer = await post('subscriptions/listen', { _meta: META, ...filter });
      expect(answer.body.error?.code).toBe(-32021);
    });
  });

  it('reads a tool header that arrives encoded', async () => {
    const encoded = `=?base64?${Buffer.from('exo_list_workspaces').toString('base64')}?=`;
    expect((await post('tools/call', call, { 'mcp-name': encoded })).status).toBe(200);
  });

  it('refuses a batch', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer token_1', 'content-type': 'application/json' },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: META } },
      ]),
    });
    expect(response.status).toBe(400);
  });
});
