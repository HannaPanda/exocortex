import {
  createHash,
  type KeyObject,
  randomBytes,
  scryptSync,
  sign,
  X509Certificate,
} from 'node:crypto';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  APP_ATTESTATION_DEBUG_PACKAGE,
  type AttestationFixtureOptions,
  buildAttestationFixture,
  fixtureSigningDigest,
  generateApiToken,
  hashAppSecret,
  issueServiceToken,
  pkceChallengeOf,
} from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { CollaborationBridgeService } from '../documents/collaboration-bridge.service';
import { configureApiHttp, createApiAdapter } from '../http-app';
import { MAILER } from '../platform/platform.module';

import {
  AppAttestationRevocationsService,
  ATTESTATION_STATUS_FETCH,
} from './app-attestation-revocations.service';
import { APP_ATTESTATION_ROOTS, APP_RELEASE_SIGNING_DIGESTS } from './app-attestation-tokens';

/**
 * Deciding approvals, proposals and questions in the Android app (issue
 * #438, ADR-140), through the whole application: the switch in the browser,
 * the key handed in with its attestation, a challenge per decision, its
 * signature, and the decision made by the services the browser's click
 * uses. Every refusal has its own case, and so does everything that must
 * stay as it was: the app token alone, a run's token, an `exo_` token.
 *
 * The attestation chains are synthetic, built by `buildAttestationFixture`
 * from a root each test makes. That root reaches the verifier only through
 * the provider `APP_ATTESTATION_ROOTS`, which this suite overrides; the
 * production module provides Google's vendored roots and nothing can change
 * them at run time. Google's revocation list is a stand-in too, and so are
 * the collaboration server and the release app's signing certificate, so
 * nothing here reaches a network. Synthetic accounts in the throwaway
 * database of `scripts/test-integration.sh`.
 */
process.env.SERVICE_TOKEN_SECRET ??= randomBytes(32).toString('hex');
loadDotEnv();

const APP_URL = process.env.APP_URL ?? 'http://localhost:3210';
const CLIENT_ID = 'exocortex-android';
const REDIRECT = 'io.github.hannapanda.exocortex:/oauth2redirect';

const PASSWORD = `decide-${randomBytes(12).toString('hex')}`;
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

/** The roots the verifier trusts in this suite: each test's own, never Google's. */
const roots: X509Certificate[] = [];
/** The release app's signing certificate, as `APP_RELEASE_SIGNING_CERT_SHA256` would name it. */
const releaseDigests: string[] = [fixtureSigningDigest()];
/** What Google's revocation list says, or null for "not reachable". */
let revocationList: { entries: Record<string, { status: string }> } | null = { entries: {} };
const statusFetch = async (): Promise<Response> => {
  if (revocationList === null) throw new Error('unreachable in this test');
  return new Response(JSON.stringify(revocationList), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
const collaboration = {
  applyToLiveSession: async () => ({
    applied: false,
    clientsCount: 0,
    yjsUpdatedAt: null,
    reachable: true,
  }),
};

let app: NestFastifyApplication;
let prisma: PrismaClient;
let revocations: AppAttestationRevocationsService;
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
}

let clientAddresses = 0;
function nextClientAddress(): string {
  clientAddresses += 1;
  return `10.44.${Math.floor(clientAddresses / 250) % 250}.${(clientAddresses % 250) + 1}`;
}

async function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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
    // Every request from an address of its own: no case here is about a rate limit.
    remoteAddress: nextClientAddress(),
    ...(payload === undefined ? {} : { payload }),
  });
  let body: Record<string, unknown> = {};
  try {
    body = response.body.length > 0 ? (JSON.parse(response.body) as Record<string, unknown>) : {};
  } catch {
    body = { raw: response.body };
  }
  return { status: response.statusCode, body };
}

async function createUser(label: string, role: 'USER' | 'ADMIN' = 'USER'): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `app-decide-${label}-${randomBytes(4).toString('hex')}@exocortex.test`,
      name: `Entscheidet ${label}`,
      emailVerified: true,
      role,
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

interface SignedInApp {
  access: string;
  deviceId: string;
}

/** A person lets an app in at the browser; the app trades the code for tokens. */
async function signInApp(who = cookie, name = 'Testtelefon'): Promise<SignedInApp> {
  const verifier = randomBytes(48).toString('base64url');
  const authorize = await call('POST', '/api/app-auth/authorization', {
    cookie: who,
    json: {
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: pkceChallengeOf(verifier),
      code_challenge_method: 'S256',
      state: 'state-1',
      scope: 'app',
      device_name: name,
    },
  });
  expect(authorize.status).toBe(200);
  const target = String(authorize.body.redirectTo);
  const code = new URLSearchParams(target.slice(REDIRECT.length + 1)).get('code') ?? '';
  const token = await call('POST', '/api/app-auth/token', {
    form: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    },
  });
  expect(token.status).toBe(200);
  const access = String(token.body.access_token);
  const row = await prisma.appAccessToken.findUniqueOrThrow({
    where: { tokenHash: hashAppSecret(access) },
  });
  return { access, deviceId: row.deviceId };
}

async function switchApprovals(
  deviceId: string,
  enabled: boolean,
  who = cookie,
  password: string | null = PASSWORD,
): Promise<Answer> {
  return call('PUT', `/api/me/app-devices/${deviceId}/approvals`, {
    cookie: who,
    json: { enabled, ...(password === null ? {} : { password }) },
  });
}

/** Asks for an enrolment challenge and hands in a key built for it. */
async function handInKey(
  device: SignedInApp,
  overrides: Partial<AttestationFixtureOptions> = {},
  options: { trustRoot?: boolean; challenge?: Buffer } = {},
): Promise<{ answer: Answer; privateKey: KeyObject }> {
  const challengeAnswer = await call('POST', '/api/app-device/key/challenge', {
    bearer: device.access,
  });
  expect(challengeAnswer.status, JSON.stringify(challengeAnswer.body)).toBe(200);
  const challenge =
    options.challenge ?? Buffer.from(String(challengeAnswer.body.challenge), 'base64url');
  const fixture = buildAttestationFixture({ challenge, ...overrides });
  if (options.trustRoot !== false) roots.push(new X509Certificate(fixture.rootPem));
  const answer = await call('PUT', '/api/app-device/key', {
    bearer: device.access,
    json: { certificateChain: fixture.chain.map((der) => der.toString('base64')) },
  });
  return { answer, privateKey: fixture.privateKey };
}

/** A device signed in, switched on and holding a key: ready to decide. */
async function readyDevice(who = cookie): Promise<SignedInApp & { key: KeyObject }> {
  const device = await signInApp(who);
  expect((await switchApprovals(device.deviceId, true, who)).status).toBe(200);
  const { answer, privateKey } = await handInKey(device);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return { ...device, key: privateKey };
}

function signText(text: string, key: KeyObject): string {
  return sign('sha256', Buffer.from(text, 'utf8'), key).toString('base64');
}

async function challengeFor(device: SignedInApp, request: unknown): Promise<Answer> {
  return call('POST', '/api/app-device/decision-challenges', {
    bearer: device.access,
    json: request,
  });
}

async function decide(
  device: SignedInApp & { key: KeyObject },
  request: unknown,
): Promise<{ challenge: Answer; decision: Answer }> {
  const challenge = await challengeFor(device, request);
  expect(challenge.status, JSON.stringify(challenge.body)).toBe(200);
  const text = String(challenge.body.challenge);
  const decision = await call('POST', '/api/app-device/decisions', {
    bearer: device.access,
    json: { challenge: text, signature: signText(text, device.key) },
  });
  return { challenge, decision };
}

async function page(markdown: string): Promise<string> {
  const created = await call('POST', `/api/workspaces/${workspaceId}/documents`, {
    cookie,
    json: { title: `Seite ${randomBytes(3).toString('hex')}` },
  });
  expect(created.status).toBe(201);
  const id = String(created.body.id);
  const written = await call('POST', `/api/documents/${id}/content`, {
    cookie,
    json: { markdown, mode: 'replace' },
  });
  expect(written.status, JSON.stringify(written.body)).toBe(201);
  return id;
}

async function writePage(id: string, markdown: string): Promise<void> {
  const written = await call('POST', `/api/documents/${id}/content`, {
    cookie,
    json: { markdown, mode: 'replace' },
  });
  expect(written.status).toBe(201);
}

/** An approval bound to a page, addressed to the person. */
async function approval(pageId: string): Promise<string> {
  const raised = await call('POST', `/api/workspaces/${workspaceId}/attention`, {
    cookie,
    json: {
      kind: 'approval',
      title: 'Darf ich die Seite ändern?',
      action: 'Die Seite um einen Absatz ergänzen',
      recipientId: userId,
      options: [
        { id: 'approve', label: 'Freigeben' },
        { id: 'decline', label: 'Ablehnen' },
      ],
      subjectPages: [{ documentId: pageId }],
    },
  });
  expect(raised.status, JSON.stringify(raised.body)).toBe(201);
  return String((raised.body.attentionItem as { id: string }).id);
}

/** An approval of a refused call in the person's chat, as the worker's loop raises it. */
async function callApproval(): Promise<{ id: string; hash: string }> {
  const conversation = await prisma.aiConversation.create({
    data: { workspaceId, createdById: userId },
  });
  const run = await prisma.aiRun.create({
    data: {
      workspaceId,
      createdById: userId,
      provider: 'mock',
      model: 'mock/model',
      messages: [],
      conversationId: conversation.id,
      status: 'COMPLETED',
    },
  });
  const tool = 'exo_comment_create';
  const args = JSON.stringify({ body: `Notiz ${randomBytes(4).toString('hex')}` });
  const hash = createHash('sha256').update(`${tool}\n${args}`).digest('hex');
  const item = await prisma.attentionItem.create({
    data: {
      workspaceId,
      kind: 'APPROVAL',
      status: 'OPEN',
      title: 'Aufruf freigeben',
      urgency: 'NORMAL',
      recipientId: userId,
      raisedByKind: 'ASSISTANT',
      raisedById: userId,
      system: false,
      aiRunId: run.id,
      options: [
        { id: 'execute', label: null },
        { id: 'skip', label: null },
      ],
      noteMode: 'NONE',
      blocking: true,
      action: 'Genau diesen Aufruf einmal ausführen.',
      subject: {
        kind: 'call',
        tool,
        arguments: args,
        hash,
        call: 1,
        expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
        external: null,
      },
      dedupeKey: `call:${workspaceId}:${userId}:${hash}`,
    },
  });
  return { id: item.id, hash };
}

/** A question that is no approval: options, and a free answer in words. */
async function question(): Promise<string> {
  const raised = await call('POST', `/api/workspaces/${workspaceId}/attention`, {
    cookie,
    json: {
      kind: 'decision',
      title: 'Welche Variante?',
      recipientId: userId,
      options: [
        { id: 'kurz', label: 'Kurz' },
        { id: 'lang', label: 'Lang' },
      ],
      noteMode: 'optional',
    },
  });
  expect(raised.status, JSON.stringify(raised.body)).toBe(201);
  return String((raised.body.attentionItem as { id: string }).id);
}

/** A handed-in proposal with one change on a page. */
async function proposal(pageId: string): Promise<{ changesetId: string; changeId: string }> {
  const created = await call('POST', `/api/workspaces/${workspaceId}/changesets`, {
    cookie,
    json: {
      title: 'Ein Absatz mehr',
      change: {
        kind: 'page',
        documentId: pageId,
        markdown: 'Neu aus dem Vorschlag',
        mode: 'append',
      },
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const changesetId = String((created.body.changeset as { id: string }).id);
  const submitted = await call('POST', `/api/changesets/${changesetId}/submit`, {
    cookie,
    json: { review: false },
  });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
  return { changesetId, changeId: String(created.body.changeId) };
}

async function markdownOf(id: string): Promise<string> {
  const answer = await call('GET', `/api/documents/${id}/export/markdown`, { cookie });
  expect(answer.status).toBe(200);
  return String(answer.body.markdown);
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'api', level: 'silent' }))
    .overrideProvider(MAILER)
    .useValue(mailer)
    // The test seam: roots this suite made, never Google's (see the top).
    .overrideProvider(APP_ATTESTATION_ROOTS)
    .useValue(roots)
    .overrideProvider(APP_RELEASE_SIGNING_DIGESTS)
    .useValue(releaseDigests)
    .overrideProvider(ATTESTATION_STATUS_FETCH)
    .useValue(statusFetch)
    .overrideProvider(CollaborationBridgeService)
    .useValue(collaboration)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createApiAdapter(), {
    logger: false,
  });
  await configureApiHttp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  revocations = moduleRef.get(AppAttestationRevocationsService);

  userId = await createUser('owner', 'ADMIN');
  otherUserId = await createUser('other');
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Entscheiden in der App',
      slug: `app-decide-${randomBytes(4).toString('hex')}`,
      members: {
        create: [
          { userId, role: 'OWNER' },
          { userId: otherUserId, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
  workspaceIds.push(workspace.id);
  cookie = await signIn(userId);
  otherCookie = await signIn(otherUserId);
});

beforeEach(() => {
  revocationList = { entries: {} };
  revocations.reset();
  releaseDigests.splice(0, releaseDigests.length, fixtureSigningDigest());
});

afterAll(async () => {
  await app?.close();
  await prisma.setting.deleteMany({ where: { key: 'apps.debugAttestationAllowed' } });
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe('as it was: the app token alone decides nothing', () => {
  it('is refused the approval, apply and reject routes', async () => {
    const device = await signInApp();
    const pageId = await page('Ausgangstext');
    const itemId = await approval(pageId);
    const { changesetId } = await proposal(pageId);
    for (const url of [
      `/api/attention/${itemId}/resolve`,
      `/api/changesets/${changesetId}/apply`,
      `/api/changesets/${changesetId}/reject`,
    ]) {
      const answer = await call('POST', url, {
        bearer: device.access,
        json: { optionId: 'approve' },
      });
      expect(answer.status, url).toBe(403);
      expect(answer.body.code, url).toBe('api_token_insufficient_scope');
    }
  });
});

describe('switching approvals on, in the browser only', () => {
  it('is off for a new device and shows so in the list', async () => {
    const device = await signInApp();
    const list = await call('GET', '/api/me/app-devices', { cookie });
    const found = (list.body.devices as { id: string; approvals: unknown }[]).find(
      (entry) => entry.id === device.deviceId,
    );
    expect(found?.approvals).toEqual({
      enabled: false,
      enrollmentOpenUntil: null,
      key: null,
      lastDecisionAt: null,
    });
  });

  it('refuses every token, the app’s own included', async () => {
    const device = await signInApp();
    const own = await call('PUT', `/api/me/app-devices/${device.deviceId}/approvals`, {
      bearer: device.access,
      json: { enabled: true, password: PASSWORD },
    });
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('api_token_insufficient_scope');

    const token = generateApiToken();
    await prisma.apiToken.create({
      data: {
        userId,
        name: 'Skript',
        tokenHash: token.tokenHash,
        prefix: token.prefix,
        scopes: ['read', 'write', 'admin'],
      },
    });
    const admin = await call('PUT', `/api/me/app-devices/${device.deviceId}/approvals`, {
      bearer: token.secret,
      json: { enabled: true, password: PASSWORD },
    });
    expect(admin.status).toBe(403);
    expect(admin.body.code).toBe('app_approvals_browser_only');
  });

  it('asks for the password, and another person’s device is not found', async () => {
    const device = await signInApp();
    const wrong = await switchApprovals(device.deviceId, true, cookie, 'falsch');
    expect(wrong.body.code).toBe('app_approvals_password_invalid');
    const none = await switchApprovals(device.deviceId, true, cookie, null);
    expect(none.body.code).toBe('app_approvals_password_invalid');
    const foreign = await switchApprovals(device.deviceId, true, otherCookie);
    expect(foreign.status).toBe(404);
  });

  it('opens a window for the key, and refuses without a revocation list', async () => {
    const device = await signInApp();
    revocationList = null;
    const refused = await switchApprovals(device.deviceId, true);
    expect(refused.status).toBe(503);
    expect(refused.body.code).toBe('app_attestation_revocation_list_unavailable');

    revocationList = { entries: {} };
    const on = await switchApprovals(device.deviceId, true);
    expect(on.status).toBe(200);
    const approvals = (
      on.body.device as { approvals: { enabled: boolean; enrollmentOpenUntil: string } }
    ).approvals;
    expect(approvals.enabled).toBe(true);
    expect(new Date(approvals.enrollmentOpenUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses to switch on while no release fingerprint is configured', async () => {
    const device = await signInApp();
    releaseDigests.splice(0, releaseDigests.length);
    const refused = await switchApprovals(device.deviceId, true);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('app_attestation_fingerprint_missing');
  });
});

describe('handing the key in', () => {
  it('stores an attested TEE key and closes the window', async () => {
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    const { answer } = await handInKey(device);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const approvals = answer.body.approvals as {
      key: { securityLevel: string; packageName: string };
      enrollmentOpenUntil: string | null;
    };
    expect(approvals.key.securityLevel).toBe('tee');
    expect(approvals.key.packageName).toBe('io.github.hannapanda.exocortex');
    expect(approvals.enrollmentOpenUntil).toBeNull();
    const stored = await prisma.appDeviceKey.findUniqueOrThrow({
      where: { deviceId: device.deviceId },
    });
    expect(stored.rootTrusted).toBe(true);
  });

  it('is refused without an open window', async () => {
    const device = await signInApp();
    const before = await call('POST', '/api/app-device/key/challenge', { bearer: device.access });
    expect(before.body.code).toBe('app_approvals_off');
    await switchApprovals(device.deviceId, true);
    await prisma.appDevice.update({
      where: { id: device.deviceId },
      data: { keyEnrollmentOpenUntil: new Date(Date.now() - 1000) },
    });
    const after = await call('POST', '/api/app-device/key/challenge', { bearer: device.access });
    expect(after.status).toBe(409);
    expect(after.body.code).toBe('app_key_enrollment_closed');
  });

  it.each([
    ['another challenge', {}, { challenge: randomBytes(32) }, 'challenge'],
    ['a chain under a root nobody trusts', {}, { trustRoot: false }, 'root'],
    ['a software key of the release app', { securityLevel: 0 }, {}, 'security_level'],
    ['a key without the per-use unlock', { authTimeout: 300 }, {}, 'user_auth'],
    ['another app', { packageName: 'com.example.other' }, {}, 'package'],
    [
      'another signing certificate',
      { signatureDigests: [fixtureSigningDigest('fremd')] },
      {},
      'signing_certificate',
    ],
  ] as const)('refuses %s', async (_label, overrides, options, reason) => {
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    const { answer } = await handInKey(device, overrides, options);
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe('app_attestation_invalid');
    expect(answer.body.details).toEqual({ reason });
    expect(await prisma.appDeviceKey.count({ where: { deviceId: device.deviceId } })).toBe(0);
  });

  it('refuses a key on the revocation list', async () => {
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    revocationList = { entries: { abc123: { status: 'REVOKED' } } };
    revocations.reset();
    const { answer } = await handInKey(device, { intermediateSerial: 0xabc123n });
    expect(answer.body.code).toBe('app_attestation_invalid');
    expect(answer.body.details).toEqual({ reason: 'revoked' });
  });

  it('spends the challenge on the first attempt, right or wrong', async () => {
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    const challenge = await call('POST', '/api/app-device/key/challenge', {
      bearer: device.access,
    });
    const bytes = Buffer.from(String(challenge.body.challenge), 'base64url');
    const bad = buildAttestationFixture({ challenge: bytes, securityLevel: 0 });
    roots.push(new X509Certificate(bad.rootPem));
    await call('PUT', '/api/app-device/key', {
      bearer: device.access,
      json: { certificateChain: bad.chain.map((der) => der.toString('base64')) },
    });
    const good = buildAttestationFixture({ challenge: bytes });
    roots.push(new X509Certificate(good.rootPem));
    const again = await call('PUT', '/api/app-device/key', {
      bearer: device.access,
      json: { certificateChain: good.chain.map((der) => der.toString('base64')) },
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('app_key_enrollment_closed');
  });

  it('takes the debug build only under the development switch, set in the browser only', async () => {
    const debug = {
      packageName: APP_ATTESTATION_DEBUG_PACKAGE,
      securityLevel: 0,
      signatureDigests: [],
    };
    let debugKey: Awaited<ReturnType<typeof prisma.appDeviceKey.findUniqueOrThrow>> | null = null;
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    const refused = await handInKey(device, debug);
    expect(refused.answer.body.details).toEqual({ reason: 'package' });

    const token = generateApiToken();
    await prisma.apiToken.create({
      data: {
        userId,
        name: 'Admin-Skript',
        tokenHash: token.tokenHash,
        prefix: token.prefix,
        scopes: ['read', 'write', 'admin'],
      },
    });
    const byToken = await call('PATCH', '/api/admin/settings', {
      bearer: token.secret,
      json: { 'apps.debugAttestationAllowed': true },
    });
    expect(byToken.status).toBe(403);
    expect(byToken.body.code).toBe('setting_browser_only');

    const byBrowser = await call('PATCH', '/api/admin/settings', {
      cookie,
      json: { 'apps.debugAttestationAllowed': true },
    });
    expect(byBrowser.status, JSON.stringify(byBrowser.body)).toBe(200);
    try {
      await switchApprovals(device.deviceId, true);
      const accepted = await handInKey(device, debug, { trustRoot: false });
      expect(accepted.answer.status, JSON.stringify(accepted.answer.body)).toBe(200);
      expect(
        (accepted.answer.body.approvals as { key: { securityLevel: string } }).key.securityLevel,
      ).toBe('software');
      // Never for the release app, switch or no switch.
      const release = await signInApp();
      await switchApprovals(release.deviceId, true);
      const releaseSoftware = await handInKey(release, { securityLevel: 0 });
      expect(releaseSoftware.answer.body.details).toEqual({ reason: 'security_level' });
      debugKey = await prisma.appDeviceKey.findUniqueOrThrow({
        where: { deviceId: device.deviceId },
      });
    } finally {
      const off = await call('PATCH', '/api/admin/settings', {
        cookie,
        json: { 'apps.debugAttestationAllowed': false },
      });
      expect(off.status).toBe(200);
    }
    // Off again: the debug build's key is gone.
    expect(await prisma.appDeviceKey.count({ where: { deviceId: device.deviceId } })).toBe(0);
    // And one that was being stored in the moment the switch went off decides
    // nothing either: it is refused and removed on its first use.
    if (debugKey === null) throw new Error('no debug key was stored');
    await prisma.appDeviceKey.create({ data: debugKey });
    const itemId = await question();
    const late = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('app_decision_no_key');
    expect(await prisma.appDeviceKey.count({ where: { deviceId: device.deviceId } })).toBe(0);
  });
});

describe('deciding with a signature', () => {
  it('answers an approval, as the person, on the path of the app', async () => {
    const device = await readyDevice();
    const pageId = await page('Ausgangstext');
    const itemId = await approval(pageId);
    const { challenge, decision } = await decide(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'approve',
    });
    expect(challenge.body.decision).toBe('answer');
    expect((challenge.body.pages as { documentId: string }[]).map((p) => p.documentId)).toEqual([
      pageId,
    ]);
    expect(decision.status, JSON.stringify(decision.body)).toBe(200);
    const item = decision.body.attentionItem as { status: string };
    expect(item.status).toBe('resolved');
    const stored = await prisma.attentionItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(stored.settledById).toBe(userId);
    expect(stored.settledByKind).toBe('HUMAN');
    expect(JSON.stringify(stored.resolution)).toContain('approve');

    const list = await call('GET', '/api/me/app-devices', { cookie });
    const found = (
      list.body.devices as { id: string; approvals: { lastDecisionAt: string | null } }[]
    ).find((entry) => entry.id === device.deviceId);
    expect(found?.approvals.lastDecisionAt).not.toBeNull();
  });

  it('applies a proposal, and the page carries it', async () => {
    const device = await readyDevice();
    const pageId = await page('Ausgangstext');
    const { changesetId, changeId } = await proposal(pageId);
    const { challenge, decision } = await decide(device, {
      kind: 'changeset',
      changesetId,
      decision: 'apply',
    });
    expect(challenge.body.decision).toBe('apply');
    expect(decision.status, JSON.stringify(decision.body)).toBe(200);
    expect(decision.body.outcomes).toEqual([
      { changeId, outcome: 'applied', errorCode: null, message: null },
    ]);
    expect(await markdownOf(pageId)).toContain('Neu aus dem Vorschlag');
  });

  it('rejects a proposal, and the page stays as it was', async () => {
    const device = await readyDevice();
    const pageId = await page('Ausgangstext');
    const { changesetId, changeId } = await proposal(pageId);
    const { decision } = await decide(device, {
      kind: 'changeset',
      changesetId,
      decision: 'reject',
      note: 'Lieber nicht',
    });
    expect(decision.status, JSON.stringify(decision.body)).toBe(200);
    expect(decision.body.outcomes).toEqual([
      { changeId, outcome: 'rejected', errorCode: null, message: null },
    ]);
    expect(await markdownOf(pageId)).not.toContain('Neu aus dem Vorschlag');
  });

  it('answers a question with an option, and one with words alone', async () => {
    const device = await readyDevice();
    const first = await question();
    const chosen = await decide(device, {
      kind: 'attention',
      attentionItemId: first,
      optionId: 'lang',
    });
    expect(chosen.decision.status, JSON.stringify(chosen.decision.body)).toBe(200);
    expect((chosen.decision.body.attentionItem as { status: string }).status).toBe('resolved');

    const second = await question();
    const words = await decide(device, {
      kind: 'attention',
      attentionItemId: second,
      note: 'Keine von beiden, bitte mittel',
    });
    expect(words.decision.status, JSON.stringify(words.decision.body)).toBe(200);
    // The note is bound by its digest, never written into the challenge.
    expect(String(words.challenge.body.challenge)).not.toContain('mittel');
    const stored = await prisma.attentionItem.findUniqueOrThrow({ where: { id: second } });
    expect(JSON.stringify(stored.resolution)).toContain('mittel');
  });

  it('runs a refused call the app has shown, bound to its hash', async () => {
    const device = await readyDevice();
    const { id, hash } = await callApproval();
    const shown = await call('GET', `/api/attention/${id}`, { bearer: device.access });
    const item = shown.body.attentionItem as { call: { hash: string; values: unknown[] } };
    expect(item.call.hash).toBe(hash);
    expect(item.call.values).toHaveLength(1);
    const { challenge, decision } = await decide(device, {
      kind: 'attention',
      attentionItemId: id,
      optionId: 'execute',
      callSha256: item.call.hash,
    });
    expect(String(challenge.body.challenge).split('\n')).toContain(`call-sha256:${hash}`);
    expect(decision.status, JSON.stringify(decision.body)).toBeLessThan(300);
    // Answered at once: the call itself runs in the worker.
    expect(decision.body.attentionItem).toMatchObject({
      status: 'resolved',
      resolution: { optionId: 'execute', callOutcome: 'pending' },
    });
  });

  it('stores only the hash of a challenge', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    const rows = await prisma.appDecisionChallenge.findMany({
      where: { deviceId: device.deviceId },
    });
    expect(rows).toHaveLength(1);
    const nonce = String(challenge.body.challenge).split('\n')[1] ?? '';
    expect(JSON.stringify(rows)).not.toContain(nonce.slice('nonce:'.length));
  });
});

describe('every refusal', () => {
  it('a challenge decides once', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    const text = String(challenge.body.challenge);
    const signature = signText(text, device.key);
    const first = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature },
    });
    expect(first.status).toBe(200);
    const second = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature },
    });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('app_decision_challenge_invalid');
  });

  it('an expired challenge decides nothing', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    await prisma.appDecisionChallenge.updateMany({
      where: { deviceId: device.deviceId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(answer.status).toBe(410);
    expect(answer.body.code).toBe('app_decision_challenge_expired');
    expect((await prisma.attentionItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe(
      'OPEN',
    );
  });

  it('a wrong signature, another text and another key decide nothing', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    const text = String(challenge.body.challenge);
    const otherKey = buildAttestationFixture({ challenge: randomBytes(32) }).privateKey;
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, otherKey) },
    });
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe('app_decision_signature_invalid');
    // Spent by that attempt: the right signature afterwards finds nothing.
    const late = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(late.body.code).toBe('app_decision_challenge_invalid');

    const fresh = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    const forged = `${String(fresh.body.challenge).replace('option:kurz', 'option:lang')}`;
    const changed = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: forged, signature: signText(forged, device.key) },
    });
    expect(changed.body.code).toBe('app_decision_challenge_invalid');
    expect((await prisma.attentionItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe(
      'OPEN',
    );
  });

  it('another device cannot redeem this device’s challenge', async () => {
    const mine = await readyDevice();
    const theirs = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(mine, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: theirs.access,
      json: { challenge: text, signature: signText(text, theirs.key) },
    });
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('app_decision_challenge_invalid');
  });

  it('a page that moved after the challenge: nothing is applied', async () => {
    const device = await readyDevice();
    const pageId = await page('Ausgangstext');
    const { changesetId } = await proposal(pageId);
    const challenge = await challengeFor(device, {
      kind: 'changeset',
      changesetId,
      decision: 'apply',
    });
    await writePage(pageId, 'Jemand hat inzwischen geschrieben');
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('app_decision_revision_changed');
    expect(await markdownOf(pageId)).not.toContain('Neu aus dem Vorschlag');
    const changeset = await prisma.changeset.findUniqueOrThrow({ where: { id: changesetId } });
    expect(changeset.closedAt).toBeNull();
  });

  it('an approval whose page moved after the challenge is not given', async () => {
    const device = await readyDevice();
    const pageId = await page('Ausgangstext');
    const itemId = await approval(pageId);
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'approve',
    });
    await writePage(pageId, 'Anders als gesehen');
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(answer.body.code).toBe('app_decision_revision_changed');
    expect((await prisma.attentionItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe(
      'OPEN',
    );
  });

  it('a refused call the app did not show, or showed otherwise, is not decided', async () => {
    const device = await readyDevice();
    const { id, hash } = await callApproval();
    const request = { kind: 'attention', attentionItemId: id, optionId: 'execute' };
    const unnamed = await challengeFor(device, request);
    expect(unnamed.body.code).toBe('app_decision_call_in_browser');
    const another = await challengeFor(device, { ...request, callSha256: 'ab'.repeat(32) });
    expect(another.body.code).toBe('app_decision_revision_changed');
    const plain = await challengeFor(device, {
      ...request,
      attentionItemId: await approval(await page('Text')),
      optionId: 'approve',
      callSha256: hash,
    });
    expect(plain.body.code).toBe('app_decision_revision_changed');

    // The call behind the item is another one when the signature comes back.
    const challenge = await challengeFor(device, { ...request, callSha256: hash });
    const row = await prisma.attentionItem.findUniqueOrThrow({ where: { id } });
    await prisma.attentionItem.update({
      where: { id },
      data: { subject: { ...(row.subject as object), hash: 'cd'.repeat(32) } },
    });
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(answer.body.code).toBe('app_decision_revision_changed');
    expect((await prisma.attentionItem.findUniqueOrThrow({ where: { id } })).status).toBe('OPEN');
  });

  it('switched off: no challenge, no decision, and the key is gone', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect((await switchApprovals(device.deviceId, false, cookie, null)).status).toBe(200);
    expect(await prisma.appDeviceKey.count({ where: { deviceId: device.deviceId } })).toBe(0);
    const text = String(challenge.body.challenge);
    const late = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(late.body.code).toBe('app_decision_challenge_invalid');
    const next = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect(next.status).toBe(403);
    expect(next.body.code).toBe('app_approvals_off');
  });

  it('switched on but no key yet', async () => {
    const device = await signInApp();
    await switchApprovals(device.deviceId, true);
    const itemId = await question();
    const answer = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('app_decision_no_key');
  });

  it('a revoked device: its token is gone and so is its key', async () => {
    const device = await readyDevice();
    const itemId = await question();
    const challenge = await challengeFor(device, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect(
      (await call('DELETE', `/api/me/app-devices/${device.deviceId}`, { cookie })).status,
    ).toBe(200);
    expect(await prisma.appDeviceKey.count({ where: { deviceId: device.deviceId } })).toBe(0);
    const text = String(challenge.body.challenge);
    const answer = await call('POST', '/api/app-device/decisions', {
      bearer: device.access,
      json: { challenge: text, signature: signText(text, device.key) },
    });
    expect(answer.status).toBe(401);
    expect(answer.body.code).toBe('api_token_invalid');
    // The same phone signed in again is a new device, without a key.
    const again = await signInApp();
    const fresh = await challengeFor(again, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'kurz',
    });
    expect(fresh.body.code).toBe('app_approvals_off');
  });

  it('another person’s device decides nothing outside their own reach', async () => {
    const strangerCookie = await signIn(await createUser('stranger'));
    const theirs = await readyDevice(strangerCookie);
    const pageId = await page('Ausgangstext');
    const itemId = await approval(pageId);
    const { changesetId } = await proposal(pageId);
    const asked = await challengeFor(theirs, {
      kind: 'attention',
      attentionItemId: itemId,
      optionId: 'approve',
    });
    expect(asked.status).toBe(404);
    const proposed = await challengeFor(theirs, {
      kind: 'changeset',
      changesetId,
      decision: 'apply',
    });
    expect(proposed.status).toBe(404);
    expect((await prisma.attentionItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe(
      'OPEN',
    );
  });
});

describe('everybody else is refused as before', () => {
  it('a session, an exo_ token and a run’s token never reach the app’s routes', async () => {
    const token = generateApiToken();
    await prisma.apiToken.create({
      data: {
        userId,
        name: 'Schreiber',
        tokenHash: token.tokenHash,
        prefix: token.prefix,
        scopes: ['read', 'write'],
      },
    });
    const run = issueServiceToken({
      secret: process.env.SERVICE_TOKEN_SECRET ?? '',
      userId,
      purpose: 'ai-tools',
      ttlSeconds: 60,
    }).token;
    const body = { challenge: 'exocortex-app-decision/1', signature: 'AAAAAAAAAAAAAAAAAAAA' };
    const bySession = await call('POST', '/api/app-device/decisions', { cookie, json: body });
    expect(bySession.body.code).toBe('app_device_only');
    const byToken = await call('POST', '/api/app-device/decisions', {
      bearer: token.secret,
      json: body,
    });
    expect(byToken.body.code).toBe('app_device_only');
    const byRun = await call('POST', '/api/app-device/decisions', { bearer: run, json: body });
    expect(byRun.status).toBe(403);
    expect(byRun.body.code).toBe('run_person_only');
  });

  it('an exo_ token and a run’s token are still refused an approval and a proposal', async () => {
    const pageId = await page('Ausgangstext');
    const itemId = await approval(pageId);
    const { changesetId } = await proposal(pageId);
    const token = generateApiToken();
    await prisma.apiToken.create({
      data: {
        userId,
        name: 'Schreiber 2',
        tokenHash: token.tokenHash,
        prefix: token.prefix,
        scopes: ['read', 'write'],
      },
    });
    const resolved = await call('POST', `/api/attention/${itemId}/resolve`, {
      bearer: token.secret,
      json: { optionId: 'approve' },
    });
    expect(resolved.body.code).toBe('attention_human_only');
    const applied = await call('POST', `/api/changesets/${changesetId}/apply`, {
      bearer: token.secret,
      json: {},
    });
    expect(applied.body.code).toBe('changeset_human_only');
    const run = issueServiceToken({
      secret: process.env.SERVICE_TOKEN_SECRET ?? '',
      userId,
      purpose: 'ai-tools',
      ttlSeconds: 60,
    }).token;
    const byRun = await call('POST', `/api/changesets/${changesetId}/apply`, {
      bearer: run,
      json: {},
    });
    expect(byRun.body.code).toBe('run_person_only');
  });
});
