import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { HOME_ASSISTANT_REDIRECT_URL } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { configureApiHttp, createApiAdapter } from '../http-app';
import { MAILER } from '../platform/platform.module';

/**
 * Home Assistant's way in (issue #222, ADR-147), against the real application
 * and the real authorization server: the requests are the ones its MCP
 * integration sends since 2026.12 (`homeassistant/components/mcp`), with a
 * client id and secret made by a person, PKCE, and the exact MCP address as
 * `resource`. The application listens on a port of its own, because the MCP
 * endpoint reaches the REST API over loopback.
 */
// Below 32768, where the system takes the ports of outgoing connections from.
const PORT = 20_000 + Math.floor(Math.random() * 12_000);
process.env.API_PORT = String(PORT);
process.env.SERVICE_TOKEN_SECRET ??= randomBytes(32).toString('hex');
loadDotEnv();

const APP_URL = process.env.APP_URL ?? 'http://localhost:3210';
const MEMORY_URL = `${APP_URL}/api/mcp/memory`;
const SCOPE = 'openid profile email offline_access';
const PASSWORD = `ha-${randomBytes(12).toString('hex')}`;

function passwordHash(): string {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(PASSWORD, salt, 64, { N: 16_384, r: 16, p: 1, maxmem: 2 ** 26 });
  return `${salt}:${key.toString('hex')}`;
}

const mailer = {
  send: async (input: { to: string }) => ({ messageId: null, accepted: [input.to], rejected: [] }),
  close: async () => undefined,
};

let app: NestFastifyApplication;
let prisma: PrismaClient;
const userIds: string[] = [];
let workspaceId = '';
let owner = { id: '', cookie: '' };
let other = { id: '', cookie: '' };

let addresses = 0;

interface Answer {
  status: number;
  headers: Record<string, unknown>;
  body: Record<string, unknown>;
}

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  options: {
    cookie?: string;
    bearer?: string;
    json?: unknown;
    form?: Record<string, string>;
  } = {},
): Promise<Answer> {
  addresses += 1;
  const headers: Record<string, string> = { origin: APP_URL };
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (options.bearer !== undefined) headers.authorization = `Bearer ${options.bearer}`;
  let payload: string | undefined;
  if (options.form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(options.form).toString();
  } else if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(options.json);
  }
  const response = await app.inject({
    method,
    url,
    headers,
    // Every request from an address of its own: no case here is about a rate limit.
    remoteAddress: `10.45.${Math.floor(addresses / 250)}.${(addresses % 250) + 1}`,
    ...(payload === undefined ? {} : { payload }),
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(response.body) as Record<string, unknown>;
  } catch {
    body = { raw: response.body };
  }
  return { status: response.statusCode, headers: response.headers, body };
}

async function person(label: string): Promise<{ id: string; cookie: string }> {
  const email = `ha-${label}-${randomBytes(4).toString('hex')}@exocortex.test`;
  const user = await prisma.user.create({ data: { email, name: label, emailVerified: true } });
  userIds.push(user.id);
  await prisma.account.create({
    data: {
      accountId: user.id,
      providerId: 'credential',
      userId: user.id,
      password: passwordHash(),
    },
  });
  const signedIn = await call('POST', '/api/auth/sign-in/email', {
    json: { email, password: PASSWORD },
  });
  expect(signedIn.status).toBe(200);
  const cookie = ([] as string[])
    .concat((signedIn.headers['set-cookie'] as string | string[] | undefined) ?? [])
    .map((entry) => entry.split(';')[0] ?? '')
    .join('; ');
  return { id: user.id, cookie };
}

interface Credentials {
  clientId: string;
  clientSecret: string;
}

async function credentials(): Promise<Credentials> {
  const made = await call('POST', '/api/me/connections/memory-client', {
    cookie: owner.cookie,
    json: {},
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect(made.body.url).toBe(MEMORY_URL);
  return made.body as unknown as Credentials;
}

/** Where the authorization endpoint sends the browser. */
async function authorize(
  client: Credentials,
  cookie: string,
  options: { resource?: string; challenge?: string } = {},
): Promise<URL> {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: HOME_ASSISTANT_REDIRECT_URL,
    state: 'state-1',
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPE,
    resource: options.resource ?? MEMORY_URL,
    ...(options.challenge === undefined
      ? {}
      : { code_challenge: options.challenge, code_challenge_method: 'S256' }),
  });
  const answer = await call('GET', `/api/auth/oauth2/authorize?${query.toString()}`, { cookie });
  const target = answer.headers.location ?? answer.body.url;
  expect(target, `${String(answer.status)} ${JSON.stringify(answer.body)}`).toBeTypeOf('string');
  return new URL(String(target), APP_URL);
}

async function connect(
  client: Credentials,
  cookie: string,
): Promise<{ access: string; refresh: string }> {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const consentPage = await authorize(client, cookie, { challenge });
  expect(consentPage.pathname).toBe('/verbinden');
  const consent = await call('POST', '/api/auth/oauth2/consent', {
    cookie,
    json: { accept: true, oauth_query: consentPage.search.slice(1) },
  });
  expect(consent.status, JSON.stringify(consent.body)).toBe(200);
  const code = new URL(String(consent.body.url)).searchParams.get('code') ?? '';
  const token = await call('POST', '/api/auth/oauth2/token', {
    form: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: HOME_ASSISTANT_REDIRECT_URL,
      code_verifier: verifier,
      resource: MEMORY_URL,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    },
  });
  expect(token.status, JSON.stringify(token.body)).toBe(200);
  return { access: String(token.body.access_token), refresh: String(token.body.refresh_token) };
}

async function refresh(client: Credentials, token: string, resource = MEMORY_URL): Promise<Answer> {
  return call('POST', '/api/auth/oauth2/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: token,
      resource,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    },
  });
}

async function mcp(
  bearer: string,
  method: string,
  params: Record<string, unknown> = {},
  path = '/api/mcp/memory',
): Promise<Answer> {
  return call('POST', path, { bearer, json: { jsonrpc: '2.0', id: 1, method, params } });
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'ha-oauth-test', level: 'silent' }))
    .overrideProvider(MAILER)
    .useValue(mailer)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createApiAdapter());
  await configureApiHttp(app);
  await app.listen(PORT, '127.0.0.1');

  owner = await person('owner');
  other = await person('other');
  const workspace = await prisma.workspace.create({
    data: {
      name: 'HA-Gedächtnis',
      slug: `ha-memory-${randomBytes(4).toString('hex')}`,
      isMemory: true,
      members: { create: { userId: owner.id, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
}, 60_000);

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
  await prisma.$disconnect();
});

describe('Home Assistant and the memory over OAuth', () => {
  it('finds the memory address in the metadata its 401 names', async () => {
    const refused = await mcp('nothing', 'initialize');
    expect(refused.status).toBe(401);
    const document = /resource_metadata="([^"]+)"/.exec(
      String(refused.headers['www-authenticate']),
    )?.[1];
    expect(document).toBe(`${APP_URL}/.well-known/oauth-protected-resource/api/mcp/memory`);
    const metadata = await call('GET', new URL(document ?? '').pathname);
    expect(metadata.body).toMatchObject({
      resource: MEMORY_URL,
      authorization_servers: [`${APP_URL}/api/auth`],
    });
    // The document every other client reads is unchanged.
    const whole = await call('GET', '/.well-known/oauth-protected-resource');
    expect(whole.body.resource).toBe(`${APP_URL}/api/mcp`);
  });

  it('connects, remembers, recalls and refreshes without asking again', async () => {
    const client = await credentials();
    const described = await call('GET', `/api/mcp/clients/${client.clientId}`, {
      cookie: owner.cookie,
    });
    expect(described.body).toMatchObject({ name: 'Home Assistant', access: 'memory' });

    const tokens = await connect(client, owner.cookie);
    const listed = await mcp(tokens.access, 'tools/list');
    const tools = (listed.body.result as { tools: { name: string }[] }).tools;
    expect(tools.map((tool) => tool.name).toSorted()).toEqual(['fetch', 'recall', 'remember']);

    const word = `Filterwechsel${randomBytes(4).toString('hex')}`;
    const remembered = await mcp(tokens.access, 'tools/call', {
      name: 'remember',
      arguments: { title: word, text: 'Der Filter wurde im März gewechselt.' },
    });
    expect(remembered.body.result, JSON.stringify(remembered.body)).not.toHaveProperty(
      'isError',
      true,
    );

    const renewed = await refresh(client, tokens.refresh);
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    const recalled = await mcp(String(renewed.body.access_token), 'tools/call', {
      name: 'recall',
      arguments: { project: 'Allgemein' },
    });
    expect(JSON.stringify(recalled.body)).toContain(word);
  });

  it('opens no other MCP endpoint and no REST route', async () => {
    const client = await credentials();
    const tokens = await connect(client, owner.cookie);
    for (const path of ['/api/mcp', '/api/mcp/compact', '/api/mcp/research']) {
      expect((await mcp(tokens.access, 'tools/list', {}, path)).status, path).toBe(401);
    }
    expect((await call('GET', '/api/session', { bearer: tokens.access })).status).toBe(401);
    const wider = await refresh(client, tokens.refresh, `${APP_URL}/api/mcp`);
    expect(wider.status).toBe(400);
  });

  it('is never let near the whole surface, and never without PKCE', async () => {
    const client = await credentials();
    const challenge = createHash('sha256').update('verifier').digest('base64url');
    const whole = await authorize(client, owner.cookie, {
      challenge,
      resource: `${APP_URL}/api/mcp`,
    });
    if (whole.pathname === '/verbinden') {
      // The refusal may come with the code instead of before the question.
      const consent = await call('POST', '/api/auth/oauth2/consent', {
        cookie: owner.cookie,
        json: { accept: true, oauth_query: whole.search.slice(1) },
      });
      const code = new URL(String(consent.body.url ?? APP_URL)).searchParams.get('code') ?? '';
      const token = await call('POST', '/api/auth/oauth2/token', {
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: HOME_ASSISTANT_REDIRECT_URL,
          code_verifier: 'verifier',
          client_id: client.clientId,
          client_secret: client.clientSecret,
        },
      });
      expect(token.body).toMatchObject({ error: 'invalid_target' });
    } else {
      expect(whole.searchParams.get('error')).toBe('invalid_target');
    }
    const plain = await authorize(client, owner.cookie);
    expect(plain.searchParams.get('error')).toBe('invalid_request');
  });

  it('refuses a wrong secret', async () => {
    const client = await credentials();
    const tokens = await connect(client, owner.cookie);
    const wrong = await refresh({ ...client, clientSecret: 'wrong' }, tokens.refresh);
    expect(wrong.body).toMatchObject({ error: 'invalid_client' });
  });

  it('serves nobody but the person who made the credentials', async () => {
    const client = await credentials();
    const tokens = await connect(client, other.cookie);
    expect((await mcp(tokens.access, 'tools/list')).status).toBe(401);
    // Nor can that person switch them off.
    await call('DELETE', `/api/me/connections/${client.clientId}`, { cookie: other.cookie });
    const row = await prisma.oauthClient.findUniqueOrThrow({
      where: { clientId: client.clientId },
    });
    expect(row.disabled).toBe(false);
  });

  it('shows unused credentials, and disconnecting ends a token that still runs', async () => {
    const client = await credentials();
    const find = async () => {
      const list = await call('GET', '/api/me/connections', { cookie: owner.cookie });
      return (list.body.applications as { clientId: string }[]).find(
        (entry) => entry.clientId === client.clientId,
      );
    };
    expect(await find()).toMatchObject({ access: 'memory', lastAuthorizedAt: null });

    const tokens = await connect(client, owner.cookie);
    expect((await mcp(tokens.access, 'tools/list')).status).toBe(200);
    await call('DELETE', `/api/me/connections/${client.clientId}`, { cookie: owner.cookie });
    expect((await mcp(tokens.access, 'tools/list')).status).toBe(401);
    expect((await refresh(client, tokens.refresh)).status).toBeGreaterThanOrEqual(400);
    expect(await find()).toBeUndefined();
  });

  it.each(['http://example.org/callback', 'foo', 'https://example.org/callback#part'])(
    'refuses %s as an address to come back to',
    async (redirectUrl) => {
      const made = await call('POST', '/api/me/connections/memory-client', {
        cookie: owner.cookie,
        json: { redirectUrl },
      });
      expect(made.status).toBe(400);
    },
  );

  it('links a client from before to the memory too, once', async () => {
    const clientId = `old-${randomBytes(6).toString('hex')}`;
    await prisma.oauthClient.create({
      data: {
        clientId,
        redirectUris: ['https://example.org/callback'],
        resources: { create: { resourceId: `${APP_URL}/api/mcp` } },
      },
    });
    const statements = readFileSync(
      `${process.cwd()}/../../packages/database/prisma/migrations/20270124010000_link_clients_to_the_memory_resource/migration.sql`,
      'utf8',
    )
      .replaceAll(/^--.*$/gm, '')
      .split(';')
      .filter((statement) => statement.trim() !== '');
    for (const statement of [...statements, ...statements]) {
      await prisma.$executeRawUnsafe(statement);
    }
    const links = await prisma.oauthClientResource.findMany({ where: { clientId } });
    expect(links.map((link) => link.resourceId).toSorted()).toEqual([
      `${APP_URL}/api/mcp`,
      MEMORY_URL,
    ]);
    await prisma.oauthClient.delete({ where: { clientId } });
  });

  it('leaves a client that registers itself as it was', async () => {
    const registered = await call('POST', '/api/auth/oauth2/register', {
      json: {
        client_name: 'Selbst angemeldet',
        redirect_uris: ['https://example.org/callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const described = await call('GET', `/api/mcp/clients/${String(registered.body.client_id)}`, {
      cookie: owner.cookie,
    });
    expect(described.body.access).toBe('full');
  });
});
