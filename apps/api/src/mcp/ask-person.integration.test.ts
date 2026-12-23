import { randomBytes, scryptSync } from 'node:crypto';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { configureApiHttp, createApiAdapter } from '../http-app';

/**
 * Asked before something is deleted for good (issue #445, ADR-151): the real
 * application, a real token and the official client with a person's answer
 * scripted. The switch is turned at the browser only.
 */
// Below 32768, where the system takes the ports of outgoing connections from.
const PORT = 20_000 + Math.floor(Math.random() * 12_000);
process.env.API_PORT = String(PORT);
process.env.SERVICE_TOKEN_SECRET ??= randomBytes(32).toString('hex');
loadDotEnv();

const APP_URL = process.env.APP_URL ?? 'http://localhost:3210';
const BASE = `http://127.0.0.1:${String(PORT)}`;
const PASSWORD = `ask-${randomBytes(12).toString('hex')}`;
const suffix = randomBytes(4).toString('hex');

let app: NestFastifyApplication;
let prisma: PrismaClient;
let userId = '';
let workspaceId = '';
let cookie = '';
let token = { id: '', secret: '' };

async function rest(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  credential: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      origin: APP_URL,
      ...credential,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function signIn(): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(PASSWORD, salt, 64, { N: 16_384, r: 16, p: 1, maxmem: 2 ** 26 });
  const email = `ask-${suffix}@exocortex.test`;
  const user = await prisma.user.create({ data: { email, name: 'Ask', emailVerified: true } });
  userId = user.id;
  await prisma.account.create({
    data: {
      accountId: userId,
      providerId: 'credential',
      userId,
      password: `${salt}:${key.toString('hex')}`,
    },
  });
  const response = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { origin: APP_URL, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0] ?? '')
    .join('; ');
}

async function trashedPage(): Promise<string> {
  const page = await prisma.document.create({
    data: {
      workspaceId,
      title: `Weg damit ${randomBytes(3).toString('hex')}`,
      type: 'PAGE',
      orderKey: randomBytes(4).toString('hex'),
      createdById: userId,
      updatedById: userId,
      archivedAt: new Date(),
    },
  });
  return page.id;
}

/** Deletes for good through a client whose person gives this answer. */
async function deletePage(
  documentId: string,
  action: 'accept' | 'decline' | 'cancel',
): Promise<{ text: string; questions: string[] }> {
  const questions: string[] = [];
  const client = new Client(
    { name: 'person', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' }, capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler('elicitation/create', (request) => {
    questions.push(request.params.message);
    return Promise.resolve(action === 'accept' ? { action, content: {} } : { action });
  });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token.secret}` } },
    }),
  );
  const result = await client.callTool({ name: 'exo_page_delete', arguments: { documentId } });
  await client.close();
  return { text: JSON.stringify(result.content), questions };
}

const exists = async (id: string): Promise<boolean> =>
  (await prisma.document.count({ where: { id } })) === 1;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'ask-person-test', level: 'silent' }))
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createApiAdapter());
  await configureApiHttp(app);
  await app.listen(PORT, '127.0.0.1');
  cookie = await signIn();
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Rückfrage',
      slug: `ask-${suffix}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
  const made = await rest(
    'POST',
    '/api/me/api-tokens',
    { cookie },
    {
      name: 'terminal',
      scopes: ['admin'],
    },
  );
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  token = { id: (made.body.token as { id: string }).id, secret: String(made.body.secret) };
}, 60_000);

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await app.close();
  await prisma.$disconnect();
});

describe('asking the person before a page is deleted for good', () => {
  it('is off for a new token, where the repeated call decides', async () => {
    const page = await trashedPage();
    const first = await deletePage(page, 'cancel');
    expect(first.questions).toEqual([]);
    expect(first.text).toContain('NICHT ausgeführt');
    expect(await exists(page)).toBe(true);
    await deletePage(page, 'cancel');
    expect(await exists(page)).toBe(false);
  });

  it('is switched at the browser, by its owner, and by no token', async () => {
    const path = `/api/me/api-tokens/${token.id}/ask-person`;
    const byToken = await rest(
      'PATCH',
      path,
      { authorization: `Bearer ${token.secret}` },
      { askPerson: true },
    );
    expect(byToken.status).toBe(403);
    expect(JSON.stringify(byToken.body)).toContain('ask_person_browser_only');
    const unknown = await rest(
      'PATCH',
      '/api/me/api-tokens/unknown/ask-person',
      { cookie },
      { askPerson: true },
    );
    expect(unknown.status).toBe(404);

    expect((await rest('PATCH', path, { cookie }, { askPerson: true })).body).toEqual({
      askPerson: true,
    });
    const listed = await rest('GET', '/api/me/api-tokens', { cookie });
    expect(listed.body.tokens).toMatchObject([{ id: token.id, askPerson: true }]);
  });

  it('then deletes on a yes only, and asks for exactly this page', async () => {
    const page = await trashedPage();
    for (const action of ['decline', 'cancel'] as const) {
      const refused = await deletePage(page, action);
      expect(refused.questions).toHaveLength(1);
      expect(refused.questions[0]).toContain('Weg damit');
      expect(refused.text).toContain('NICHT ausgeführt');
      expect(await exists(page)).toBe(true);
    }
    const done = await deletePage(page, 'accept');
    expect(done.questions).toHaveLength(1);
    expect(await exists(page)).toBe(false);
  });
});
