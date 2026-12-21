import { randomBytes, scryptSync } from 'node:crypto';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  APP_REFRESH_REUSE_GRACE_SECONDS,
  appTokenMayRequest,
  authIssuer,
  hashAppSecret,
  mcpResourceIdentifier,
  pkceChallengeOf,
  verifyMcpAccessToken,
} from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { type AuthorizationRevocation } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { RedisRevocationBus } from '@exocortex/queue';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { configureApiHttp, createApiAdapter } from '../http-app';
import { MAILER } from '../platform/platform.module';

/**
 * Sign-in for the native apps (issue #434, ADR-138), through the whole
 * application: a person signs in at the browser and says yes, the app trades
 * the code for tokens with PKCE, refreshes, is refused where it may not go,
 * and ends when it is signed out, revoked or caught replaying a token. Since
 * issue #437 the requests that race each other are sent truly in parallel:
 * two refreshes of the app's own, a third one, and one code exchanged twice.
 * The last block holds the OAuth flow of the MCP connectors (ADR-018) to what
 * it was, because the two servers share a host and must not share tokens.
 *
 * Synthetic accounts in the throwaway database of
 * `scripts/test-integration.sh`; nothing here reaches a network.
 */
// Set before the environment is read: an OAuth MCP client is answered with a
// service token of its own, which needs the secret. The CI has no `.env`.
process.env.SERVICE_TOKEN_SECRET ??= randomBytes(32).toString('hex');
loadDotEnv();

const APP_URL = process.env.APP_URL ?? 'http://localhost:3210';
const CLIENT_ID = 'exocortex-android';
const REDIRECT = 'io.github.hannapanda.exocortex:/oauth2redirect';
const DEBUG_REDIRECT = 'io.github.hannapanda.exocortex.debug:/oauth2redirect';

const PASSWORD = `app-${randomBytes(12).toString('hex')}`;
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
  send: async (input: { to: string }) => ({
    messageId: null,
    accepted: [input.to],
    rejected: [],
  }),
  close: async () => undefined,
};

let app: NestFastifyApplication;
let prisma: PrismaClient;
let bus: RedisRevocationBus;
const revocations: AuthorizationRevocation[] = [];
/** Every route the application registered, as the router names it (issue #437). */
const routes: { method: string; url: string }[] = [];
const userIds: string[] = [];
const workspaceIds: string[] = [];

let userId = '';
let otherUserId = '';
let workspaceId = '';
let cookie = '';
let otherCookie = '';

interface Answer {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
}

/**
 * The token and revocation endpoints allow 30 requests a minute per address,
 * and this suite makes more than that within a minute. Each of its requests
 * there comes from an address of its own, so the limit is never what a test
 * meets; no test here is about the limit.
 */
let clientAddresses = 0;
function nextClientAddress(): string {
  clientAddresses += 1;
  return `10.43.${Math.floor(clientAddresses / 250) % 250}.${(clientAddresses % 250) + 1}`;
}

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { cookie?: string; bearer?: string; json?: unknown; form?: Record<string, string> } = {},
): Promise<Answer> {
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
    ...(payload === undefined ? {} : { payload }),
    ...(url.startsWith('/api/app-auth/token') || url.startsWith('/api/app-auth/revoke')
      ? { remoteAddress: nextClientAddress() }
      : {}),
  });
  let body: Record<string, unknown> = {};
  try {
    body = response.body.length > 0 ? (JSON.parse(response.body) as Record<string, unknown>) : {};
  } catch {
    body = { raw: response.body };
  }
  return { status: response.statusCode, body, headers: response.headers };
}

async function createUser(label: string): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `app-auth-${label}-${randomBytes(4).toString('hex')}@exocortex.test`,
      name: `App ${label}`,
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

function verifierPair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: pkceChallengeOf(verifier) };
}

function authorizationRequest(
  challenge: string,
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-1',
    scope: 'app',
    device_name: 'Testtelefon',
    ...overrides,
  };
}

/** The person says yes at the browser; answers the code from the redirect. */
async function approve(
  challenge: string,
  overrides: Record<string, string> = {},
  who: string = cookie,
): Promise<string> {
  const answer = await call('POST', '/api/app-auth/authorization', {
    cookie: who,
    json: authorizationRequest(challenge, overrides),
  });
  expect(answer.status).toBe(200);
  const target = String(answer.body.redirectTo);
  const redirect = overrides.redirect_uri ?? REDIRECT;
  expect(target.startsWith(`${redirect}?`)).toBe(true);
  const query = new URLSearchParams(target.slice(redirect.length + 1));
  expect(query.get('state')).toBe('state-1');
  return query.get('code') ?? '';
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

async function signInApp(name = 'Testtelefon'): Promise<Tokens> {
  const { verifier, challenge } = verifierPair();
  const code = await approve(challenge, { device_name: name });
  const answer = await call('POST', '/api/app-auth/token', {
    form: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    },
  });
  expect(answer.status).toBe(200);
  return answer.body as unknown as Tokens;
}

async function refresh(token: string): Promise<Answer> {
  return call('POST', '/api/app-auth/token', {
    form: { grant_type: 'refresh_token', refresh_token: token, client_id: CLIENT_ID },
  });
}

function codeForm(code: string, verifier: string): Record<string, string> {
  return {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: CLIENT_ID,
    code_verifier: verifier,
  };
}

async function deviceIdOf(tokens: Tokens): Promise<string> {
  const row = await prisma.appAccessToken.findUniqueOrThrow({
    where: { tokenHash: hashAppSecret(tokens.access_token) },
  });
  return row.deviceId;
}

/** Waits until the revocation for this device has come round the bus. */
async function revocationFor(deviceId: string): Promise<AuthorizationRevocation> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const found = revocations.find((entry) => entry.credentialId === `app:${deviceId}`);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no revocation for app:${deviceId}`);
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
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      for (const method of ([] as string[]).concat(route.method)) {
        routes.push({ method, url: route.url });
      }
    });
  await configureApiHttp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  bus = new RedisRevocationBus({
    redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
    logger: createLogger({ name: 'app-auth-test', level: 'silent' }),
  });
  await bus.subscribe((revocation) => {
    revocations.push(revocation);
  });

  userId = await createUser('owner');
  otherUserId = await createUser('other');
  const workspace = await prisma.workspace.create({
    data: {
      name: 'App Bereich',
      slug: `app-auth-${randomBytes(4).toString('hex')}`,
      members: { create: [{ userId, role: 'OWNER' }] },
    },
  });
  workspaceId = workspace.id;
  workspaceIds.push(workspace.id);
  cookie = await signIn(userId);
  otherCookie = await signIn(otherUserId);
});

afterAll(async () => {
  await bus?.close();
  await app?.close();
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe('the consent at the browser', () => {
  it('names the app and the device before the person decides', async () => {
    const { challenge } = verifierPair();
    const query = new URLSearchParams(authorizationRequest(challenge)).toString();
    const answer = await call('GET', `/api/app-auth/authorization?${query}`, { cookie });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      clientName: 'eXocortex Android',
      deviceName: 'Testtelefon',
      scopes: ['app'],
      problem: null,
    });
    expect(answer.body.denyRedirect).toBe(`${REDIRECT}?error=access_denied&state=state-1`);
  });

  it('asks a signed-out browser to sign in first', async () => {
    const { challenge } = verifierPair();
    const query = new URLSearchParams(authorizationRequest(challenge)).toString();
    expect((await call('GET', `/api/app-auth/authorization?${query}`)).status).toBe(401);
  });

  it('never offers a redirect that is not registered verbatim', async () => {
    const { challenge } = verifierPair();
    for (const redirect of [`${REDIRECT}/x`, 'https://example.org/cb', 'evil:/oauth2redirect']) {
      const query = new URLSearchParams(
        authorizationRequest(challenge, { redirect_uri: redirect }),
      ).toString();
      const preview = await call('GET', `/api/app-auth/authorization?${query}`, { cookie });
      expect(preview.body).toMatchObject({ problem: 'invalid_redirect_uri', denyRedirect: null });
      const yes = await call('POST', '/api/app-auth/authorization', {
        cookie,
        json: authorizationRequest(challenge, { redirect_uri: redirect }),
      });
      expect(yes.status).toBe(400);
    }
  });

  it('accepts the debug build’s redirect too', async () => {
    const { challenge } = verifierPair();
    expect(await approve(challenge, { redirect_uri: DEBUG_REDIRECT })).toMatch(/^exoc_/);
  });

  it('is given only by a browser session, never by a token', async () => {
    const tokens = await signInApp('Token-Versuch');
    const { challenge } = verifierPair();
    const answer = await call('POST', '/api/app-auth/authorization', {
      bearer: tokens.access_token,
      json: authorizationRequest(challenge),
    });
    expect(answer.status).toBe(403);
    const preview = await call(
      'GET',
      `/api/app-auth/authorization?${new URLSearchParams(authorizationRequest(challenge)).toString()}`,
      { bearer: tokens.access_token },
    );
    expect(preview.body.code).toBe('app_authorization_browser_only');
  });
});

describe('the token endpoint', () => {
  it('signs an app in with PKCE and lets it call the REST API', async () => {
    const tokens = await signInApp();
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.expires_in).toBe(900);
    expect(tokens.scope).toBe('app');
    expect(tokens.access_token).toMatch(/^exoa_/);
    expect(tokens.refresh_token).toMatch(/^exor_/);

    const workspaces = await call('GET', '/api/workspaces', { bearer: tokens.access_token });
    expect(workspaces.status).toBe(200);

    // Only hashes are stored.
    const deviceId = await deviceIdOf(tokens);
    const stored = await prisma.appRefreshToken.findMany({ where: { deviceId } });
    expect(JSON.stringify(stored)).not.toContain(tokens.refresh_token);
  });

  it('answers without caching and in OAuth’s own error shape', async () => {
    const answer = await call('POST', '/api/app-auth/token', {
      form: { grant_type: 'authorization_code', client_id: CLIENT_ID },
    });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe('invalid_request');
    expect(answer.headers['cache-control']).toBe('no-store');
    const unknown = await call('POST', '/api/app-auth/token', {
      form: { grant_type: 'password', client_id: CLIENT_ID },
    });
    expect(unknown.body.error).toBe('unsupported_grant_type');
    const stranger = await call('POST', '/api/app-auth/token', {
      form: { grant_type: 'refresh_token', refresh_token: 'x', client_id: 'chatgpt' },
    });
    expect(stranger.body.error).toBe('invalid_client');
  });

  it('refuses a wrong verifier, and the code is spent by the attempt', async () => {
    const { verifier, challenge } = verifierPair();
    const code = await approve(challenge);
    const wrong = await call('POST', '/api/app-auth/token', {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        code_verifier: verifierPair().verifier,
      },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('invalid_grant');
    const right = await call('POST', '/api/app-auth/token', {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        code_verifier: verifier,
      },
    });
    expect(right.body.error).toBe('invalid_grant');
  });

  it('refuses a redirect other than the one the code was given for', async () => {
    const { verifier, challenge } = verifierPair();
    const code = await approve(challenge);
    const answer = await call('POST', '/api/app-auth/token', {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: DEBUG_REDIRECT,
        client_id: CLIENT_ID,
        code_verifier: verifier,
      },
    });
    expect(answer.body.error).toBe('invalid_grant');
  });

  it('ends the device a code made when the code is exchanged again', async () => {
    const { verifier, challenge } = verifierPair();
    const code = await approve(challenge);
    const form = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    };
    const first = await call('POST', '/api/app-auth/token', { form });
    expect(first.status).toBe(200);
    const tokens = first.body as unknown as Tokens;
    const replay = await call('POST', '/api/app-auth/token', { form });
    expect(replay.body.error).toBe('invalid_grant');
    expect((await call('GET', '/api/workspaces', { bearer: tokens.access_token })).status).toBe(
      401,
    );
  });

  it('ends the device when one code is exchanged twice at the same moment (#437)', async () => {
    // Several codes, each sent twice at once, all in parallel: the second
    // exchange of each must find the device the first one made, however
    // the two interleave.
    const codes = await Promise.all(
      Array.from({ length: 4 }, async (_, index) => {
        const { verifier, challenge } = verifierPair();
        return { code: await approve(challenge, { device_name: `Doppelt ${index}` }), verifier };
      }),
    );
    const answers = await Promise.all(
      codes.flatMap(({ code, verifier }) => [
        call('POST', '/api/app-auth/token', { form: codeForm(code, verifier) }),
        call('POST', '/api/app-auth/token', { form: codeForm(code, verifier) }),
      ]),
    );
    for (const [index, { code }] of codes.entries()) {
      const pair = answers.slice(index * 2, index * 2 + 2);
      expect(pair.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 400]);
      expect(pair.find((answer) => answer.status === 400)?.body.error).toBe('invalid_grant');
      const issued = pair.find((answer) => answer.status === 200)?.body as unknown as Tokens;
      const row = await prisma.appAuthorizationCode.findUniqueOrThrow({
        where: { codeHash: hashAppSecret(code) },
      });
      expect(row.deviceId).not.toBeNull();
      const device = await prisma.appDevice.findUniqueOrThrow({
        where: { id: row.deviceId ?? '' },
      });
      expect(device.revokedReason).toBe('code_reuse');
      expect((await call('GET', '/api/workspaces', { bearer: issued.access_token })).status).toBe(
        401,
      );
      expect((await refresh(issued.refresh_token)).body.error).toBe('invalid_grant');
    }
  });

  it('rotates the refresh token on every use', async () => {
    const tokens = await signInApp();
    const next = await refresh(tokens.refresh_token);
    expect(next.status).toBe(200);
    const rotated = next.body as unknown as Tokens;
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect(rotated.access_token).not.toBe(tokens.access_token);
    expect((await call('GET', '/api/workspaces', { bearer: rotated.access_token })).status).toBe(
      200,
    );
    const again = await refresh(rotated.refresh_token);
    expect(again.status).toBe(200);
  });

  it('revokes the whole family when a spent refresh token comes back', async () => {
    const tokens = await signInApp('Gestohlen');
    const deviceId = await deviceIdOf(tokens);
    const next = (await refresh(tokens.refresh_token)).body as unknown as Tokens;
    // The chain moved on: the token after the spent one was used, so the
    // spent one is a copy even inside the grace window (issue #437).
    const newest = (await refresh(next.refresh_token)).body as unknown as Tokens;

    const replay = await refresh(tokens.refresh_token);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');

    // The newest pair is gone with the old one: the device is over.
    expect((await refresh(newest.refresh_token)).body.error).toBe('invalid_grant');
    const refused = await call('GET', '/api/workspaces', { bearer: newest.access_token });
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('api_token_invalid');
    const device = await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.revokedReason).toBe('refresh_reuse');
    expect((await revocationFor(deviceId)).reason).toBe('app_device_revoked');
  });

  it('answers two refreshes at once with two pairs, and keeps them one chain (#437)', async () => {
    const tokens = await signInApp('Gleichzeitig');
    const deviceId = await deviceIdOf(tokens);
    const answers = await Promise.all([
      refresh(tokens.refresh_token),
      refresh(tokens.refresh_token),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const [first, second] = answers.map((answer) => answer.body as unknown as Tokens);
    if (first === undefined || second === undefined) throw new Error('two answers expected');
    expect(first.refresh_token).not.toBe(second.refresh_token);
    for (const pair of [first, second]) {
      expect((await call('GET', '/api/workspaces', { bearer: pair.access_token })).status).toBe(
        200,
      );
    }
    expect((await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } })).revokedAt).toBe(
      null,
    );

    // The app goes on with one of them; the other pair is retired with it.
    const next = await refresh(second.refresh_token);
    expect(next.status).toBe(200);
    const retired = await call('GET', '/api/workspaces', { bearer: first.access_token });
    expect(retired.status).toBe(401);
    const going = (next.body as unknown as Tokens).access_token;
    expect((await call('GET', '/api/workspaces', { bearer: going })).status).toBe(200);

    // A retired token presented later is a replay, not a second grace.
    expect((await refresh(first.refresh_token)).body.error).toBe('invalid_grant');
    const device = await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.revokedReason).toBe('refresh_reuse');
    expect((await call('GET', '/api/workspaces', { bearer: going })).status).toBe(401);
  });

  it('ends the device when a spent refresh token comes back after the window (#437)', async () => {
    const tokens = await signInApp('Nach dem Fenster');
    const deviceId = await deviceIdOf(tokens);
    const next = (await refresh(tokens.refresh_token)).body as unknown as Tokens;
    await prisma.appRefreshToken.update({
      where: { tokenHash: hashAppSecret(tokens.refresh_token) },
      data: { rotatedAt: new Date(Date.now() - (APP_REFRESH_REUSE_GRACE_SECONDS + 1) * 1000) },
    });

    const replay = await refresh(tokens.refresh_token);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');
    expect((await refresh(next.refresh_token)).body.error).toBe('invalid_grant');
    expect((await call('GET', '/api/workspaces', { bearer: next.access_token })).status).toBe(401);
    const device = await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.revokedReason).toBe('refresh_reuse');
  });

  it('ends the device at a third presentation inside the window (#437)', async () => {
    const tokens = await signInApp('Dreimal');
    const deviceId = await deviceIdOf(tokens);
    const answers = await Promise.all([
      refresh(tokens.refresh_token),
      refresh(tokens.refresh_token),
      refresh(tokens.refresh_token),
    ]);
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 200, 400]);
    const device = await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.revokedReason).toBe('refresh_reuse');
    for (const answer of answers.filter((entry) => entry.status === 200)) {
      const pair = answer.body as unknown as Tokens;
      expect((await call('GET', '/api/workspaces', { bearer: pair.access_token })).status).toBe(
        401,
      );
      expect((await refresh(pair.refresh_token)).body.error).toBe('invalid_grant');
    }
  });

  it('tells an expired access token apart from a revoked one', async () => {
    const tokens = await signInApp();
    await prisma.appAccessToken.update({
      where: { tokenHash: hashAppSecret(tokens.access_token) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const answer = await call('GET', '/api/workspaces', { bearer: tokens.access_token });
    expect(answer.status).toBe(401);
    expect(answer.body.code).toBe('api_token_expired');
  });
});

describe('what an app may reach', () => {
  let access = '';

  beforeAll(async () => {
    access = (await signInApp('Umfang')).access_token;
  });

  it('chats: starts, renames and reads a conversation of its own', async () => {
    const created = await call('POST', '/api/ai/conversations', {
      bearer: access,
      json: { workspaceId, documentId: null },
    });
    expect(created.status).toBe(201);
    const conversationId = (created.body.conversation as { id: string }).id;
    const renamed = await call('PATCH', `/api/ai/conversations/${conversationId}`, {
      bearer: access,
      json: { title: 'Aus der App' },
    });
    expect(renamed.status).toBe(200);
    const read = await call('GET', `/api/ai/conversations/${conversationId}`, { bearer: access });
    expect(read.status).toBe(200);
  });

  it('starts a run that only proposes, and may stop it', async () => {
    const created = await call('POST', '/api/ai/conversations', {
      bearer: access,
      json: { workspaceId, documentId: null },
    });
    const conversationId = (created.body.conversation as { id: string }).id;
    const posted = await call('POST', `/api/ai/conversations/${conversationId}/messages`, {
      bearer: access,
      json: { content: 'Hallo aus der App' },
    });
    expect(posted.status).toBe(201);
    const runId = (posted.body.run as { id: string }).id;
    const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: runId } });
    // The app may not change pages, so neither may the run it starts.
    expect(run.writeMode).toBe('PROPOSE');
    const stopped = await call('POST', `/api/ai/runs/${runId}/cancel`, { bearer: access });
    expect(stopped.status).toBe(201);
  });

  it('starts a run with no ceiling when the person writes in the browser', async () => {
    const created = await call('POST', '/api/ai/conversations', {
      cookie,
      json: { workspaceId, documentId: null },
    });
    const conversationId = (created.body.conversation as { id: string }).id;
    const posted = await call('POST', `/api/ai/conversations/${conversationId}/messages`, {
      cookie,
      json: { content: 'Hallo aus dem Browser' },
    });
    expect(posted.status).toBe(201);
    const runId = (posted.body.run as { id: string }).id;
    const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.writeMode).toBeNull();
    await call('POST', `/api/ai/runs/${runId}/cancel`, { cookie });
  });

  it('reads a file through the checked route, never a signed address', async () => {
    const answer = await call('GET', '/api/attachments/none/download?direct=1', {
      bearer: access,
    });
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe('api_token_insufficient_scope');
  });

  it('is refused the admin API, every token route and the account itself', async () => {
    for (const [method, url] of [
      ['GET', '/api/admin/users'],
      ['GET', '/api/me/api-tokens'],
      ['POST', '/api/me/api-tokens'],
      ['GET', '/api/me/connections'],
      ['GET', '/api/me/app-devices'],
      ['POST', `/api/workspaces/${workspaceId}/attachments/upload-tickets`],
      ['POST', '/api/me/channels/telegram/pairing-code'],
      ['POST', '/api/me/data-exports'],
      ['POST', '/api/me/account-deletion'],
      ['GET', '/api/me/ai-connections'],
      ['GET', '/api/me/outgoing-shares'],
      ['GET', '/api/me/shares'],
      ['GET', `/api/workspaces/${workspaceId}/shares`],
      ['POST', `/api/workspaces/${workspaceId}/documents`],
    ] as const) {
      const answer = await call(method, url, { bearer: access, json: {} });
      expect(answer.status, `${method} ${url}`).toBe(403);
      expect(answer.body.code, `${method} ${url}`).toBe('api_token_insufficient_scope');
    }
  });

  it('is refused exactly the routes that name shares, whatever an id says (#437)', () => {
    const withIds = (url: string, id: string): string =>
      url.replace(/:[A-Za-z0-9_]+/gu, id).replace(/\*$/u, id);
    const literalSegments = (url: string): string[] =>
      url.split('/').filter((segment) => segment.length > 0 && !segment.startsWith(':'));
    const named = routes.filter(({ url }) =>
      literalSegments(url).some((segment) => segment.includes('share')),
    );
    // Every route refused for its name before issue #437, listed: each stays
    // refused, reads included, and a new one makes this list (and the test)
    // change on purpose.
    expect([...new Set(named.map(({ method, url }) => `${method} ${url}`))].sort()).toEqual(
      [
        'DELETE /api/shares/:shareId',
        'GET /api/documents/:documentId/inherited-shares',
        'GET /api/documents/:documentId/shares',
        'GET /api/me/outgoing-shares',
        'GET /api/me/shares',
        'GET /api/share/:token',
        'GET /api/share/:token/attachments/:attachmentId',
        'GET /api/share/:token/pages/:documentId',
        'GET /api/workspaces/:workspaceId/shares',
        'HEAD /api/documents/:documentId/inherited-shares',
        'HEAD /api/documents/:documentId/shares',
        'HEAD /api/me/outgoing-shares',
        'HEAD /api/me/shares',
        'HEAD /api/share/:token',
        'HEAD /api/share/:token/attachments/:attachmentId',
        'HEAD /api/share/:token/pages/:documentId',
        'HEAD /api/workspaces/:workspaceId/shares',
        'PATCH /api/shares/:shareId',
        'POST /api/documents/:documentId/shares',
      ].sort(),
    );
    for (const { method, url } of named) {
      for (const id of ['x1', 'share-x1']) {
        const path = withIds(url, id);
        expect(appTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
        expect(appTokenMayRequest(method, path, { readsOnly: true }), `${method} ${path}`).toBe(
          false,
        );
      }
    }
    // An id that contains the word changes no other route's answer.
    expect(routes.length).toBeGreaterThan(200);
    for (const { method, url } of routes) {
      for (const declared of [{}, { readsOnly: true }]) {
        expect(
          appTokenMayRequest(method, withIds(url, 'share-x1'), declared),
          `${method} ${url}`,
        ).toBe(appTokenMayRequest(method, withIds(url, 'x1'), declared));
      }
    }
  });

  it('reaches a conversation and a page whose id contains the word (#437)', async () => {
    // Neither exists; what matters is that the route's own service answers,
    // not the token's refusal.
    for (const url of [
      `/api/ai/conversations/share-${randomBytes(4).toString('hex')}`,
      `/api/documents/myshares-${randomBytes(4).toString('hex')}`,
    ]) {
      const answer = await call('GET', url, { bearer: access });
      expect(answer.body.code, url).not.toBe('api_token_insufficient_scope');
      expect([403, 404], url).toContain(answer.status);
    }
    const refused = await call('GET', '/api/me/shares', { bearer: access });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('api_token_insufficient_scope');
  });

  it('is no credential at the MCP endpoint', async () => {
    const answer = await call('POST', '/api/mcp', {
      bearer: access,
      json: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(answer.status).toBe(401);
  });
});

describe('signing an app out', () => {
  it('lists each sign-in as a device of its own account only', async () => {
    const tokens = await signInApp('Liste');
    const deviceId = await deviceIdOf(tokens);
    const mine = await call('GET', '/api/me/app-devices', { cookie });
    expect(mine.status).toBe(200);
    const devices = mine.body.devices as { id: string; name: string; clientName: string }[];
    expect(devices.find((device) => device.id === deviceId)).toMatchObject({
      name: 'Liste',
      clientName: 'eXocortex Android',
    });
    const theirs = await call('GET', '/api/me/app-devices', { cookie: otherCookie });
    expect((theirs.body.devices as unknown[]).length).toBe(0);
    expect(
      (await call('DELETE', `/api/me/app-devices/${deviceId}`, { cookie: otherCookie })).status,
    ).toBe(404);
  });

  it('refuses the API at once and ends its connections when the person revokes it', async () => {
    const tokens = await signInApp('Widerruf');
    const deviceId = await deviceIdOf(tokens);
    expect((await call('GET', '/api/workspaces', { bearer: tokens.access_token })).status).toBe(
      200,
    );

    const revoked = await call('DELETE', `/api/me/app-devices/${deviceId}`, { cookie });
    expect(revoked.status).toBe(200);

    const refused = await call('GET', '/api/workspaces', { bearer: tokens.access_token });
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('api_token_invalid');
    expect((await refresh(tokens.refresh_token)).body.error).toBe('invalid_grant');
    const notice = await revocationFor(deviceId);
    expect(notice).toMatchObject({
      userId,
      workspaceId: null,
      reason: 'app_device_revoked',
      credentialId: `app:${deviceId}`,
    });
    const listed = await call('GET', '/api/me/app-devices', { cookie });
    expect((listed.body.devices as { id: string }[]).some((d) => d.id === deviceId)).toBe(false);
  });

  it('signs out with the revocation endpoint, answering alike for any token', async () => {
    const tokens = await signInApp('Abmelden');
    const deviceId = await deviceIdOf(tokens);
    const answer = await call('POST', '/api/app-auth/revoke', {
      form: { token: tokens.refresh_token, client_id: CLIENT_ID },
    });
    expect(answer.status).toBe(200);
    expect((await call('GET', '/api/workspaces', { bearer: tokens.access_token })).status).toBe(
      401,
    );
    const device = await prisma.appDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.revokedReason).toBe('sign_out');
    const unknown = await call('POST', '/api/app-auth/revoke', {
      form: { token: 'exor_nothing', client_id: CLIENT_ID },
    });
    expect(unknown.status).toBe(200);
  });

  it('ends every app of an account that is switched off', async () => {
    const id = await createUser('disabled');
    const own = await signIn(id);
    const { verifier, challenge } = verifierPair();
    const code = await approve(challenge, {}, own);
    const tokens = (
      await call('POST', '/api/app-auth/token', {
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT,
          client_id: CLIENT_ID,
          code_verifier: verifier,
        },
      })
    ).body as unknown as Tokens;
    await prisma.user.update({ where: { id }, data: { disabledAt: new Date() } });
    const refused = await call('GET', '/api/workspaces', { bearer: tokens.access_token });
    expect(refused.status).toBe(403);
    expect((await refresh(tokens.refresh_token)).body.error).toBe('invalid_grant');
  });
});

describe('the OAuth flow of the MCP connectors stays as it was', () => {
  it('registers, asks for consent, issues an MCP token, and that token opens nothing else', async () => {
    const redirect = 'https://connector.example/callback';
    const registered = await call('POST', '/api/auth/oauth2/register', {
      json: {
        client_name: 'Regression Connector',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
    expect(registered.status).toBeLessThan(300);
    const clientId = String(registered.body.client_id);

    const { verifier, challenge } = verifierPair();
    const resource = mcpResourceIdentifier(APP_URL);
    const authorize = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'openid profile email offline_access',
      state: 'mcp-state',
      resource,
    });
    const started = await app.inject({
      method: 'GET',
      url: `/api/auth/oauth2/authorize?${authorize.toString()}`,
      headers: { origin: APP_URL, cookie },
    });
    // Consent is unconditional (`forceConsentPrompt`): the browser is sent
    // to the consent page, never straight back to the client.
    expect([302, 303]).toContain(started.statusCode);
    const consentUrl = new URL(String(started.headers.location), APP_URL);
    expect(consentUrl.pathname).toBe('/verbinden');

    const consent = await call('POST', '/api/auth/oauth2/consent', {
      cookie,
      json: { accept: true, oauth_query: consentUrl.searchParams.toString() },
    });
    expect(consent.status).toBe(200);
    const back = new URL(String(consent.body.url ?? consent.body.redirect_uri));
    expect(`${back.origin}${back.pathname}`).toBe(redirect);
    const code = back.searchParams.get('code') ?? '';

    const exchanged = await call('POST', '/api/auth/oauth2/token', {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        client_id: clientId,
        code_verifier: verifier,
        resource,
      },
    });
    expect(exchanged.status).toBe(200);
    const accessToken = String(exchanged.body.access_token);

    const verified = await verifyMcpAccessToken({ prisma, accessToken, appUrl: APP_URL });
    expect(verified.valid).toBe(true);
    const atMcp = await app.inject({
      method: 'POST',
      url: '/api/mcp',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'regression', version: '1' },
        },
      }),
    });
    expect(atMcp.statusCode).toBe(200);
    expect(authIssuer(APP_URL)).toBe(`${APP_URL}/api/auth`);

    // An MCP token is no REST credential, and no app token either.
    expect((await call('GET', '/api/workspaces', { bearer: accessToken })).status).toBe(401);
    expect(
      (
        await call('POST', '/api/app-auth/token', {
          form: { grant_type: 'refresh_token', refresh_token: accessToken, client_id: CLIENT_ID },
        })
      ).body.error,
    ).toBe('invalid_grant');
    // The app's client is not one of the MCP server's clients.
    const appAtMcp = await app.inject({
      method: 'GET',
      url: `/api/auth/oauth2/authorize?${new URLSearchParams({ ...Object.fromEntries(authorize), client_id: CLIENT_ID, redirect_uri: REDIRECT }).toString()}`,
      headers: { origin: APP_URL, cookie },
    });
    const location = String(appAtMcp.headers.location ?? '');
    expect(location.startsWith(REDIRECT)).toBe(false);
  });
});
