import { randomBytes, scryptSync } from 'node:crypto';
import { type AddressInfo, connect } from 'node:net';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { APP_ACCESS_TOKEN_PREFIX, generateAppSecret } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { type ApplicationEvent } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { RedisEventBus, RedisRevocationBus } from '@exocortex/queue';

import { AppModule } from '../../app.module';
import { LOGGER } from '../../common/logger.provider';
import { configureApiHttp, createApiAdapter } from '../../http-app';
import { MAILER } from '../../platform/platform.module';

/**
 * A run's event stream for token clients (issue #435, ADR-139), through the
 * whole application on a real socket: what a signed-in app receives, how it
 * resumes after a dropped connection, who is refused, and how a revoked
 * credential or a withdrawn membership ends the stream.
 *
 * Synthetic accounts in the throwaway database and Redis of
 * `scripts/test-integration.sh`. The worker is not running: the test
 * publishes the run's events on the bus itself, the way the worker would.
 */
// The CI has no `.env`; nothing here signs a service token, but the API's
// environment schema is read whole.
process.env.SERVICE_TOKEN_SECRET ??= randomBytes(32).toString('hex');
loadDotEnv();

const APP_URL = process.env.APP_URL ?? 'http://localhost:3210';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';

const PASSWORD = `stream-${randomBytes(12).toString('hex')}`;
const PASSWORD_HASH = (() => {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(PASSWORD.normalize('NFKC'), salt, 64, {
    N: 16_384,
    r: 16,
    p: 1,
    maxmem: 128 * 16_384 * 16 * 2,
  });
  return `${salt}:${key.toString('hex')}`;
})();

const mailer = {
  send: async (input: { to: string }) => ({ messageId: null, accepted: [input.to], rejected: [] }),
  close: async () => undefined,
};

let app: NestFastifyApplication;
let prisma: PrismaClient;
let bus: RedisEventBus;
let revocations: RedisRevocationBus;
let baseUrl = '';
const userIds: string[] = [];
const workspaceIds: string[] = [];
const openStreams: Stream[] = [];

let ownerId = '';
let memberId = '';
let strangerId = '';
let workspaceId = '';
let ownerCookie = '';
let memberCookie = '';
let strangerCookie = '';

interface Message {
  id: string | null;
  event: string;
  data: { type: string; payload: Record<string, unknown> };
}

interface Stream {
  status: number;
  messages: Message[];
  /** Resolves once the server ended the response. */
  ended: Promise<void>;
  isEnded: () => boolean;
  waitFor: (predicate: (messages: Message[]) => boolean, timeoutMs?: number) => Promise<void>;
  abort: () => void;
}

/** One SSE message, or `null` for a comment or a field without data. */
function parseBlock(block: string): Message | null {
  const fields = new Map<string, string>();
  for (const line of block.split('\n')) {
    const colon = line.indexOf(': ');
    if (colon > 0) fields.set(line.slice(0, colon), line.slice(colon + 2));
  }
  const data = fields.get('data');
  if (data === undefined) return null;
  return {
    id: fields.get('id') ?? null,
    event: fields.get('event') ?? '',
    data: JSON.parse(data) as Message['data'],
  };
}

/** Opens a stream and reads it as it arrives; resolves once the headers are in. */
async function openStream(runId: string, headers: Record<string, string>): Promise<Stream> {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/ai/runs/${runId}/events`, {
    headers: { accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  const messages: Message[] = [];
  let done = false;
  let ended: Promise<void> = Promise.resolve();
  let sawRetry = false;
  if (response.ok && response.body !== null) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    ended = (async () => {
      try {
        for (;;) {
          const { value, done: finished } = await reader.read();
          if (finished) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            boundary = buffer.indexOf('\n\n');
            if (block.startsWith('retry:')) sawRetry = true;
            const message = parseBlock(block);
            if (message !== null) messages.push(message);
          }
        }
      } catch {
        // Aborted by the test's own cleanup.
      } finally {
        done = true;
      }
    })();
  } else {
    await response.text();
    done = true;
  }
  const stream: Stream = {
    status: response.status,
    messages,
    ended,
    isEnded: () => done,
    waitFor: async (predicate, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(messages)) {
        if (Date.now() > deadline) {
          throw new Error(`timed out; got ${messages.map((entry) => entry.event).join(', ')}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    abort: () => controller.abort(),
  };
  openStreams.push(stream);
  // The first frame is written in the same step the stream is registered,
  // so once it is here every event published afterwards reaches it.
  const deadline = Date.now() + 5_000;
  while (response.ok && !sawRetry && !done && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return stream;
}

const types = (stream: Stream): string[] => stream.messages.map((message) => message.event);
const deltas = (stream: Stream): number[] =>
  stream.messages
    .filter((message) => message.event === 'ai.run.progress')
    .map((message) => Number(message.data.payload.sequence));

async function publish(
  event: Omit<ApplicationEvent, 'correlationId' | 'emittedAt'>,
): Promise<void> {
  await bus.publish({
    ...event,
    correlationId: 'run-stream-test',
    emittedAt: new Date().toISOString(),
  } as ApplicationEvent);
}

async function progress(runId: string, sequence: number, recipient = ownerId): Promise<void> {
  await publish({
    type: 'ai.run.progress',
    workspaceId,
    payload: {
      runId,
      status: 'running',
      delta: `Wort${String(sequence)} `,
      sequence,
      recipientUserId: recipient,
    },
  });
}

async function createRun(
  status: 'RUNNING' | 'COMPLETED' | 'CANCELLED' = 'RUNNING',
  createdById = ownerId,
): Promise<string> {
  const run = await prisma.aiRun.create({
    data: {
      workspaceId,
      createdById,
      provider: 'mock',
      model: 'mock/test',
      messages: [],
      status,
      startedAt: new Date(),
      ...(status === 'COMPLETED'
        ? { resultText: 'Die ganze Antwort.', finishedAt: new Date() }
        : {}),
      ...(status === 'CANCELLED'
        ? { errorCode: 'ai_cancelled', cancelledAt: new Date(), finishedAt: new Date() }
        : {}),
    },
  });
  return run.id;
}

async function createUser(label: string): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `run-stream-${label}-${randomBytes(4).toString('hex')}@exocortex.test`,
      name: `Stream ${label}`,
      emailVerified: true,
    },
  });
  userIds.push(user.id);
  await prisma.account.create({
    data: {
      accountId: user.id,
      providerId: 'credential',
      userId: user.id,
      password: PASSWORD_HASH,
    },
  });
  return user.id;
}

async function signIn(id: string): Promise<string> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id } });
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin: APP_URL, 'content-type': 'application/json' },
    payload: JSON.stringify({ email: user.email, password: PASSWORD }),
  });
  expect(response.statusCode).toBe(200);
  return ([] as string[])
    .concat(response.headers['set-cookie'] ?? [])
    .map((entry) => entry.split(';')[0] ?? '')
    .join('; ');
}

/** A signed-in app as ADR-138 leaves it: a device and a fresh access token. */
async function signInApp(userId: string): Promise<{ deviceId: string; token: string }> {
  const device = await prisma.appDevice.create({
    data: { userId, clientId: 'exocortex-android', name: 'Testtelefon', scopes: ['app'] },
  });
  const access = generateAppSecret(APP_ACCESS_TOKEN_PREFIX);
  await prisma.appAccessToken.create({
    data: {
      deviceId: device.id,
      tokenHash: access.hash,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    },
  });
  return { deviceId: device.id, token: access.secret };
}

async function createApiToken(cookie: string): Promise<{ id: string; secret: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/me/api-tokens',
    headers: { origin: APP_URL, cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'Stream-Test', scopes: ['read'] }),
  });
  expect(response.statusCode).toBe(201);
  const body = JSON.parse(response.body) as { token: { id: string }; secret: string };
  return { id: body.token.id, secret: body.secret };
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'api', level: 'silent' }))
    .overrideProvider(MAILER)
    .useValue(mailer)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createApiAdapter(), {
    logger: false,
  });
  await configureApiHttp(app);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${String(address.port)}`;

  const logger = createLogger({ name: 'run-stream-test', level: 'silent' });
  bus = new RedisEventBus({ redisUrl: REDIS_URL, logger });
  revocations = new RedisRevocationBus({ redisUrl: REDIS_URL, logger });

  ownerId = await createUser('owner');
  memberId = await createUser('member');
  strangerId = await createUser('stranger');
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Stream Bereich',
      slug: `run-stream-${randomBytes(4).toString('hex')}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: memberId, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
  workspaceIds.push(workspace.id);
  ownerCookie = await signIn(ownerId);
  memberCookie = await signIn(memberId);
  strangerCookie = await signIn(strangerId);
}, 60_000);

afterEach(() => {
  for (const stream of openStreams.splice(0)) stream.abort();
});

afterAll(async () => {
  await bus?.close();
  await revocations?.close();
  await app?.close();
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

/**
 * One request on a socket of its own, read until the server closes it. `fetch`
 * hides exactly what this is about: what the answer says about the connection,
 * and whether the server then keeps its word.
 */
async function requestUntilClosed(
  path: string,
  token: string,
  onHead: () => Promise<void>,
): Promise<{ head: string; body: string; closed: boolean }> {
  const { hostname, port } = new URL(baseUrl);
  const socket = connect(Number(port), hostname);
  let received = '';
  let announced = false;
  const closed = await new Promise<boolean>((resolve, reject) => {
    // Well under the server's keep-alive timeout, which would close it too.
    const patience = setTimeout(() => resolve(false), 5_000);
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8');
      if (announced || !received.includes('\r\n\r\n')) return;
      announced = true;
      onHead().catch(reject);
    });
    socket.on('error', reject);
    socket.on('end', () => {
      clearTimeout(patience);
      resolve(true);
    });
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        `Host: ${hostname}`,
        'Connection: close',
        'Accept: text/event-stream',
        `Authorization: Bearer ${token}`,
        '',
        '',
      ].join('\r\n'),
    );
  }).finally(() => socket.destroy());
  const boundary = received.indexOf('\r\n\r\n');
  return {
    head: received.slice(0, boundary).toLowerCase(),
    body: received.slice(boundary),
    closed,
  };
}

// A proxy that asked for `Connection: close` and was answered `keep-alive`
// keeps the connection for its next request, which Node then refuses with a
// bare 400 ("Data after `Connection: close`"): nginx did, and the request after
// a run's stream failed.
describe('the connection after a stream', () => {
  it('closes with the run’s stream when the request asked for it', async () => {
    const runId = await createRun('COMPLETED');
    const { token } = await signInApp(ownerId);
    const answer = await requestUntilClosed(`/api/ai/runs/${runId}/events`, token, async () => {});
    expect(answer.head).toContain('http/1.1 200');
    expect(answer.body).toContain('ai.run.completed');
    expect(answer.head).not.toContain('keep-alive');
    expect(answer.closed).toBe(true);
  }, 30_000);

  it('closes with the MCP change feed when the request asked for it', async () => {
    const { secret } = await createApiToken(ownerCookie);
    const answer = await requestUntilClosed('/api/mcp/changes', secret, () =>
      revocations.publish({
        userId: ownerId,
        workspaceId: null,
        reason: 'account_disabled',
        correlationId: 'run-stream-test',
        emittedAt: new Date().toISOString(),
      }),
    );
    expect(answer.head).toContain('http/1.1 200');
    expect(answer.head).not.toContain('keep-alive');
    expect(answer.closed).toBe(true);
  }, 30_000);
});

describe('what a signed-in app receives', () => {
  it('gets the run’s progress, phases, tool calls, its own reasoning and the end', async () => {
    const runId = await createRun();
    const { token } = await signInApp(ownerId);
    const stream = await openStream(runId, { authorization: `Bearer ${token}` });
    expect(stream.status).toBe(200);

    await publish({ type: 'ai.run.phase', workspaceId, payload: { runId, phase: 'generating' } });
    await progress(runId, 1);
    await publish({
      type: 'ai.run.tool_call',
      workspaceId,
      payload: {
        runId,
        iteration: 1,
        toolName: 'exo_search',
        status: 'started',
        target: null,
        subject: null,
      },
    });
    // Another person's reasoning never reaches this stream (ADR-087).
    await publish({
      type: 'ai.run.reasoning',
      workspaceId,
      payload: { runId, recipientUserId: memberId, turn: 1, delta: 'fremd', sequence: 1 },
    });
    await publish({
      type: 'ai.run.reasoning',
      workspaceId,
      payload: { runId, recipientUserId: ownerId, turn: 1, delta: 'eigen', sequence: 2 },
    });
    // An event of another run is none of its business.
    await progress('other-run-0001', 1);
    await progress(runId, 2);
    await publish({
      type: 'ai.run.completed',
      workspaceId,
      payload: {
        runId,
        status: 'completed',
        text: 'Wort1 Wort2',
        usage: null,
        recipientUserId: ownerId,
      },
    });

    await stream.ended;
    expect(types(stream)).toEqual([
      'ai.run.phase',
      'ai.run.progress',
      'ai.run.tool_call',
      'ai.run.reasoning',
      'ai.run.progress',
      'ai.run.completed',
    ]);
    const first = stream.messages[1];
    expect(first?.id).toBe('1');
    expect(first?.data).toMatchObject({
      type: 'ai.run.progress',
      workspaceId,
      payload: { runId, delta: 'Wort1 ', sequence: 1, recipientUserId: ownerId },
    });
    expect(stream.messages[3]?.data.payload).toMatchObject({ delta: 'eigen' });
    expect(stream.messages[5]?.data.payload).toMatchObject({ text: 'Wort1 Wort2' });
  }, 30_000);

  it('ends with the failure, diagnosis included', async () => {
    const runId = await createRun();
    const { token } = await signInApp(ownerId);
    const stream = await openStream(runId, { authorization: `Bearer ${token}` });

    await publish({
      type: 'ai.run.failed',
      workspaceId,
      payload: {
        runId,
        status: 'failed',
        errorCode: 'ai_provider_error',
        reason: 'The provider refused',
        detail: 'Der Anbieter hat abgelehnt.',
        detailKey: null,
        detailArgs: null,
        recipientUserId: ownerId,
      },
    });

    await stream.ended;
    expect(types(stream)).toEqual(['ai.run.failed']);
    expect(stream.messages[0]?.data.payload).toMatchObject({
      errorCode: 'ai_provider_error',
      detail: 'Der Anbieter hat abgelehnt.',
    });
  }, 30_000);

  it('answers a run that already ended with its end, at once', async () => {
    const { token } = await signInApp(ownerId);
    const completed = await openStream(await createRun('COMPLETED'), {
      authorization: `Bearer ${token}`,
    });
    await completed.ended;
    expect(types(completed)).toEqual(['ai.run.completed']);
    expect(completed.messages[0]?.data.payload).toMatchObject({
      status: 'completed',
      text: 'Die ganze Antwort.',
    });

    const cancelled = await openStream(await createRun('CANCELLED'), {
      authorization: `Bearer ${token}`,
    });
    await cancelled.ended;
    expect(types(cancelled)).toEqual(['ai.run.failed']);
    expect(cancelled.messages[0]?.data.payload).toMatchObject({
      status: 'cancelled',
      errorCode: 'ai_cancelled',
    });
  }, 30_000);

  it('notices an end nobody announced, such as a cancellation', async () => {
    const runId = await createRun();
    const { token } = await signInApp(ownerId);
    const stream = await openStream(runId, { authorization: `Bearer ${token}` });

    await prisma.aiRun.update({
      where: { id: runId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), finishedAt: new Date() },
    });

    await stream.waitFor((messages) => messages.length > 0, 15_000);
    await stream.ended;
    expect(types(stream)).toEqual(['ai.run.failed']);
    expect(stream.messages[0]?.data.payload).toMatchObject({ status: 'cancelled' });
  }, 30_000);
});

describe('resuming after a dropped connection', () => {
  it('replays what a new stream missed and resumes after Last-Event-ID without a second copy', async () => {
    const runId = await createRun();
    const { token } = await signInApp(ownerId);
    const bearer = { authorization: `Bearer ${token}` };
    const first = await openStream(runId, bearer);
    for (const sequence of [1, 2, 3]) await progress(runId, sequence);
    await first.waitFor(() => deltas(first).length === 3);
    first.abort();

    // Opened after the deltas were written: the race between the message
    // that starts a run and the stream that follows it.
    const fresh = await openStream(runId, bearer);
    const resumed = await openStream(runId, { ...bearer, 'last-event-id': '2' });
    await fresh.waitFor(() => deltas(fresh).length === 3);
    await resumed.waitFor(() => deltas(resumed).length === 1);

    await progress(runId, 4);
    // A delta the bus delivers twice is still written once.
    await progress(runId, 4);
    await progress(runId, 5);
    await fresh.waitFor(() => deltas(fresh).includes(5));
    await resumed.waitFor(() => deltas(resumed).includes(5));

    expect(deltas(fresh)).toEqual([1, 2, 3, 4, 5]);
    expect(deltas(resumed)).toEqual([3, 4, 5]);
    expect(resumed.messages.map((message) => message.id)).toEqual(['3', '4', '5']);
    expect(types(resumed)).not.toContain('ai.run.gap');
  }, 30_000);

  it('says which deltas it no longer has, before the next one', async () => {
    const runId = await createRun();
    const { token } = await signInApp(ownerId);
    const stream = await openStream(runId, { authorization: `Bearer ${token}` });

    await progress(runId, 1);
    // Deltas 2 and 3 never reached this process.
    await progress(runId, 4);
    await stream.waitFor(() => deltas(stream).includes(4));

    expect(types(stream)).toEqual(['ai.run.progress', 'ai.run.gap', 'ai.run.progress']);
    expect(stream.messages[1]?.data).toEqual({
      type: 'ai.run.gap',
      payload: { runId, afterSequence: 1, nextSequence: 4 },
    });
  }, 30_000);
});

describe('who is refused', () => {
  it('opens no stream without a credential, for a stranger, or for a member who did not ask', async () => {
    const runId = await createRun();
    await progress(runId, 1);

    const anonymous = await openStream(runId, {});
    expect(anonymous.status).toBe(401);

    const stranger = await openStream(runId, { cookie: strangerCookie });
    expect(stranger.status).toBe(404);

    // A chat run is its requester's alone (ADR-108): another member of the
    // workspace is answered as if it did not exist.
    const member = await openStream(runId, { cookie: memberCookie });
    expect(member.status).toBe(404);

    const strangerApp = await signInApp(strangerId);
    const viaApp = await openStream(runId, { authorization: `Bearer ${strangerApp.token}` });
    expect(viaApp.status).toBe(404);

    for (const refused of [anonymous, stranger, member, viaApp]) {
      expect(refused.messages).toEqual([]);
    }
  }, 30_000);

  it('ends the stream when the account’s membership is withdrawn', async () => {
    const runId = await createRun('RUNNING', memberId);
    const stream = await openStream(runId, { cookie: memberCookie });
    expect(stream.status).toBe(200);

    await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: memberId } });
    await revocations.publish({
      userId: memberId,
      workspaceId,
      reason: 'workspace_membership_removed',
      emittedAt: new Date().toISOString(),
      correlationId: 'run-stream-test',
    });

    await stream.ended;
    expect(stream.messages.at(-1)?.data).toEqual({
      type: 'ai.run.stream_closed',
      payload: { runId, reason: 'access_revoked' },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: memberId, role: 'MEMBER' },
    });
  }, 30_000);
});

describe('revocation ends the stream at once (ADR-029)', () => {
  async function revokedBy(
    open: () => Promise<Stream>,
    revoke: () => Promise<number>,
    runId: string,
  ): Promise<void> {
    const stream = await open();
    expect(stream.status).toBe(200);
    // Long before the periodic check would have noticed.
    const startedAt = Date.now();
    expect(await revoke()).toBeLessThan(300);
    await stream.ended;
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(stream.messages.at(-1)?.data).toEqual({
      type: 'ai.run.stream_closed',
      payload: { runId, reason: 'credential_revoked' },
    });
  }

  it('for a signed-in app, and only for the stream it opened', async () => {
    const runId = await createRun();
    const app1 = await signInApp(ownerId);
    const app2 = await signInApp(ownerId);
    const other = await openStream(runId, { authorization: `Bearer ${app2.token}` });

    await revokedBy(
      () => openStream(runId, { authorization: `Bearer ${app1.token}` }),
      async () =>
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/me/app-devices/${app1.deviceId}`,
            headers: { origin: APP_URL, cookie: ownerCookie },
          })
        ).statusCode,
      runId,
    );

    await progress(runId, 1);
    await other.waitFor(() => deltas(other).includes(1));
    expect(other.isEnded()).toBe(false);
  }, 30_000);

  it('for an exo_ token', async () => {
    const runId = await createRun();
    const token = await createApiToken(ownerCookie);
    await revokedBy(
      () => openStream(runId, { authorization: `Bearer ${token.secret}` }),
      async () =>
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/me/api-tokens/${token.id}`,
            headers: { origin: APP_URL, cookie: ownerCookie },
          })
        ).statusCode,
      runId,
    );
  }, 30_000);

  it('for a browser session that signs out', async () => {
    const runId = await createRun();
    const session = await signIn(ownerId);
    await revokedBy(
      () => openStream(runId, { cookie: session }),
      async () =>
        (
          await app.inject({
            method: 'POST',
            url: '/api/auth/sign-out',
            headers: { origin: APP_URL, cookie: session, 'content-type': 'application/json' },
            payload: '{}',
          })
        ).statusCode,
      runId,
    );
  }, 30_000);
});
