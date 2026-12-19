import { randomBytes, scryptSync } from 'node:crypto';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { type OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { generateApiToken, OAUTH_CLIENT_REGISTRATION_MAX_BYTES } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { buildOpenApiDocument, configureApiHttp, createApiAdapter } from '../http-app';
import { MAILER } from '../platform/platform.module';

import { secretKeys } from './secret-keys';

/**
 * The response audit (issue #220): what the API actually answers, over HTTP,
 * to each kind of caller.
 *
 * Everything below goes through the real application -- the module graph,
 * the guards, the Fastify hooks `main.ts` installs (`http-app.ts` is shared
 * with it) -- and looks at the bytes that come back. Static types and Swagger
 * decorators describe what a route means to return; this asserts what it
 * does return, which is the only thing a caller ever sees.
 *
 * Four questions, each a describe block, and a fifth for the answers of
 * Better Auth under `/api/auth/*`, which no OpenAPI contract describes:
 *
 *  1. who may read what: a matrix of critical routes against callers
 *     (owner, member, guest, page grantee, stranger, read-only token,
 *     page-confined token, revoked and expired token, switched-off account,
 *     nobody);
 *  2. whether a successful answer carries a field its contract does not
 *     declare. The contract is the route's `@ApiOkResponse` schema, which
 *     is the zod schema rendered for output, so its objects are closed;
 *  3. whether any answer or any log line carries secret material: the raw
 *     tokens, the stored provider key, a password hash, a token hash;
 *  4. whether a field a client adds to a write is ignored rather than obeyed.
 *
 * Adding a route to the audit is adding a row to `ROUTES`: the path as the
 * OpenAPI document spells it, how to fill it, and what each caller gets.
 * `docs/security.md` ("Response surfaces") carries the inventory and the
 * recipe.
 *
 * Everything is synthetic and lives in the throwaway database of
 * `scripts/test-integration.sh`; nothing here reaches a network.
 */

// Set before the environment is read, so the credential and link encryption
// run under a key of this test's own rather than whatever `.env` holds.
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.LOG_LEVEL = 'debug';
loadDotEnv();

type Caller =
  | 'owner'
  | 'member'
  | 'guest'
  | 'grantee'
  | 'stranger'
  | 'readToken'
  | 'pageToken'
  | 'revoked'
  | 'expired'
  | 'disabled'
  | 'anonymous';

const CALLERS: readonly Caller[] = [
  'owner',
  'member',
  'guest',
  'grantee',
  'stranger',
  'readToken',
  'pageToken',
  'revoked',
  'expired',
  'disabled',
  'anonymous',
];

/**
 * Who is shown a public link's address again (ADR-044, addendum 2026-09-24):
 * the callers holding the workspace as ADMIN or OWNER. Everybody else gets
 * `token: null`.
 */
const MAY_MANAGE_SHARES: readonly Caller[] = ['owner', 'readToken', 'pageToken'];

/** 403 and 404 are both a refusal; which one a route uses is its own choice. */
type Expected = number | 'denied';

/**
 * Callers whose credential is not valid at all, and what every route answers
 * them: 401 for a credential that is missing, withdrawn or expired, 403 for
 * one that is fine but belongs to an account that has been switched off
 * (`account_disabled`, so the client can say why).
 */
const INVALID: Partial<Record<Caller, number>> = {
  revoked: 401,
  expired: 401,
  disabled: 403,
  anonymous: 401,
};

interface Fixture {
  workspaceId: string;
  strangerWorkspaceId: string;
  secretPageId: string;
  sharedPageId: string;
  runId: string;
  sharedRunId: string;
  attachmentId: string;
  linkToken: string;
  ownerId: string;
  memberId: string;
}

interface RouteCase {
  /** The OpenAPI path, `{param}` style, so the contract can be looked up. */
  path: string;
  url: (fixture: Fixture) => string;
  /** What each valid caller gets. The invalid ones always get 401. */
  expect: Partial<Record<Caller, Expected>>;
  /** Further checks on a successful answer, per caller. */
  check?: (caller: Caller, body: unknown, fixture: Fixture) => void;
}

/** The admin API: a global admin with an `admin`-scoped token, nobody else. */
const ADMIN_ONLY: RouteCase['expect'] = {
  owner: 200,
  member: 403,
  guest: 403,
  grantee: 403,
  stranger: 403,
  readToken: 403,
  pageToken: 403,
};

const ROUTES: readonly RouteCase[] = [
  {
    path: '/api/workspaces',
    url: () => '/api/workspaces',
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 200,
      stranger: 200,
      readToken: 200,
    },
    check: (caller, body, fixture) => {
      const ids = JSON.stringify(body);
      if (caller === 'stranger' || caller === 'grantee') {
        expect(ids).not.toContain(fixture.workspaceId);
      }
      if (caller !== 'stranger') expect(ids).not.toContain(fixture.strangerWorkspaceId);
    },
  },
  {
    path: '/api/workspaces/{workspaceId}',
    url: (f) => `/api/workspaces/${f.workspaceId}`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/members',
    url: (f) => `/api/workspaces/${f.workspaceId}/members`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/settings',
    url: (f) => `/api/workspaces/${f.workspaceId}/settings`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/credentials',
    url: (f) => `/api/workspaces/${f.workspaceId}/credentials`,
    expect: {
      owner: 200,
      member: 'denied',
      guest: 'denied',
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/mcp-servers',
    url: (f) => `/api/workspaces/${f.workspaceId}/mcp-servers`,
    expect: {
      owner: 200,
      member: 'denied',
      guest: 'denied',
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/shares',
    url: (f) => `/api/workspaces/${f.workspaceId}/shares`,
    // A confined token is answered with the grants on the pages it reaches.
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 200,
    },
    check: (caller, body, fixture) => {
      if (caller === 'pageToken') expect(JSON.stringify(body)).not.toContain(fixture.secretPageId);
      if (!MAY_MANAGE_SHARES.includes(caller)) {
        expect(JSON.stringify(body)).not.toContain(fixture.linkToken);
      }
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/documents/tree',
    url: (f) => `/api/workspaces/${f.workspaceId}/documents/tree`,
    // A grantee and a confined token get the part of the tree they reach.
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 200,
      stranger: 'denied',
      readToken: 200,
      pageToken: 200,
    },
    check: (caller, body, fixture) => {
      if (caller === 'grantee' || caller === 'pageToken') {
        expect(JSON.stringify(body)).not.toContain(fixture.secretPageId);
      }
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/search',
    url: (f) => `/api/workspaces/${f.workspaceId}/search?q=Steuerunterlagen`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 200,
    },
    check: (caller, body, fixture) => {
      if (caller === 'grantee' || caller === 'pageToken' || caller === 'guest') {
        expect(JSON.stringify(body)).not.toContain(fixture.secretPageId);
      }
    },
  },
  {
    path: '/api/documents/{documentId}',
    url: (f) => `/api/documents/${f.secretPageId}`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/documents/{documentId}',
    url: (f) => `/api/documents/${f.sharedPageId}`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 200,
      stranger: 'denied',
      readToken: 200,
      pageToken: 200,
    },
  },
  {
    path: '/api/documents/{documentId}/shares',
    url: (f) => `/api/documents/${f.sharedPageId}/shares`,
    // Somebody holding the page through a share is told nothing about the
    // other grants: an empty list rather than a refusal, because the badge
    // asking this runs on every page view.
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 200,
      stranger: 'denied',
      readToken: 200,
      pageToken: 200,
    },
    check: (caller, body, fixture) => {
      if (caller === 'grantee') expect(body).toEqual({ shares: [], inherited: [] });
      if (!MAY_MANAGE_SHARES.includes(caller)) {
        expect(JSON.stringify(body)).not.toContain(fixture.linkToken);
      }
    },
  },
  // A chat's run belongs to the person who asked (issue #357): every other
  // member, guest or not, is answered as if it did not exist.
  ...(
    [
      ['/api/ai/runs/{runId}', ''],
      ['/api/ai/runs/{runId}/inspection', '/inspection'],
      ['/api/ai/runs/{runId}/changes', '/changes'],
    ] as const
  ).map(([path, suffix]): RouteCase => ({
    path,
    url: (f) => `/api/ai/runs/${f.runId}${suffix}`,
    expect: {
      owner: 200,
      member: 404,
      guest: 404,
      grantee: 404,
      stranger: 404,
      readToken: 200,
      pageToken: 'denied',
    },
  })),
  // A run the workspace shares (here a column fill) stays readable by its
  // members, as before.
  {
    path: '/api/ai/runs/{runId}',
    url: (f) => `/api/ai/runs/${f.sharedRunId}`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/attachments/{attachmentId}/text/info',
    url: (f) => `/api/attachments/${f.attachmentId}/text/info`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/admin/users',
    url: () => '/api/admin/users',
    expect: ADMIN_ONLY,
  },
  {
    path: '/api/me/api-tokens',
    url: () => '/api/me/api-tokens',
    expect: {
      owner: 200,
      member: 403,
      guest: 403,
      grantee: 403,
      stranger: 200,
      readToken: 403,
      pageToken: 403,
    },
    check: (caller, body) => {
      // A list of one's own tokens, never another account's.
      if (caller === 'stranger') {
        const names = JSON.stringify(body);
        expect(names).not.toContain('owner full');
      }
    },
  },
  {
    path: '/api/me/connections',
    url: () => '/api/me/connections',
    // The OAuth clients an account has connected sit beside its API tokens,
    // so they take the same `admin` scope.
    expect: {
      owner: 200,
      member: 403,
      guest: 403,
      grantee: 403,
      stranger: 200,
      readToken: 403,
      pageToken: 403,
    },
  },
  {
    path: '/api/me/shares',
    url: () => '/api/me/shares',
    expect: { owner: 200, grantee: 200, stranger: 200 },
    check: (caller, body, fixture) => {
      if (caller === 'stranger') expect(JSON.stringify(body)).not.toContain(fixture.sharedPageId);
    },
  },
  {
    path: '/api/workspaces/{workspaceId}/invitations',
    url: (f) => `/api/workspaces/${f.workspaceId}/invitations`,
    expect: {
      owner: 200,
      member: 'denied',
      guest: 'denied',
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
  {
    path: '/api/admin/invitations',
    url: () => '/api/admin/invitations',
    expect: ADMIN_ONLY,
  },
  {
    path: '/api/admin/settings',
    url: () => '/api/admin/settings',
    expect: ADMIN_ONLY,
  },
  {
    path: '/api/admin/overview',
    url: () => '/api/admin/overview',
    expect: ADMIN_ONLY,
  },
  {
    path: '/api/ai/conversations',
    url: (f) => `/api/ai/conversations?workspaceId=${f.workspaceId}`,
    expect: {
      owner: 200,
      member: 200,
      guest: 200,
      grantee: 'denied',
      stranger: 'denied',
      readToken: 200,
      pageToken: 'denied',
    },
  },
];

// --- The application and its log ------------------------------------------

const logLines: string[] = [];
const logSink = {
  write(line: string): void {
    logLines.push(line);
  },
};

let app: NestFastifyApplication;
let openApi: OpenAPIObject;
let prisma: PrismaClient;
const fixture = {} as Fixture;
const tokens = {} as Record<Caller, string | null>;
const userIds: string[] = [];
const workspaceIds: string[] = [];

/** Every answer seen, for the scans that look across all of them. */
interface Observed {
  caller: string;
  method: string;
  url: string;
  status: number;
  body: string;
}
const observed: Observed[] = [];

/** Values that must never leave the server, whoever asks. */
const secrets: { label: string; value: string }[] = [];

const PROVIDER_KEY = `sk-or-v1-${randomBytes(24).toString('hex')}`;
/**
 * The password of the accounts that sign in through Better Auth, and its hash
 * in Better Auth's own format (scrypt, `salt:key`, as the seed script writes
 * it), so the sign-in below is the real one.
 */
const PASSWORD = `audit-${randomBytes(12).toString('hex')}`;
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

/** Mail the API would have sent; a black hole that keeps the message. */
const sentMail: { to: string; message: { template: string; url?: string } }[] = [];
const mailer = {
  send: async (input: { to: string; message: { template: string; url?: string } }) => {
    sentMail.push(input);
    return { messageId: null, accepted: [input.to], rejected: [] };
  },
  close: async () => undefined,
};

/**
 * Better Auth logs through `console`, not through the API's logger, and in
 * production both end up in the journal. Everything it writes here is kept
 * for the log scan, and kept off the test output.
 */
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

async function call(
  caller: Caller,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: unknown }> {
  const token = tokens[caller];
  const response = await app.inject({
    method,
    url,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  observed.push({ caller, method, url, status: response.statusCode, body: response.body });
  let body: unknown = null;
  try {
    body = response.body.length > 0 ? (JSON.parse(response.body) as unknown) : null;
  } catch {
    body = response.body;
  }
  return { status: response.statusCode, body };
}

async function createUser(label: string, role: 'USER' | 'ADMIN' = 'USER'): Promise<string> {
  const suffix = randomBytes(4).toString('hex');
  const user = await prisma.user.create({
    data: {
      email: `audit-${label}-${suffix}@exocortex.test`,
      name: `Audit ${label}`,
      emailVerified: true,
      role,
    },
  });
  userIds.push(user.id);
  return user.id;
}

async function createToken(
  userId: string,
  name: string,
  scopes: string[],
  extra: { expiresAt?: Date; revokedAt?: Date; pageId?: string } = {},
): Promise<string> {
  const generated = generateApiToken();
  await prisma.apiToken.create({
    data: {
      userId,
      name,
      tokenHash: generated.tokenHash,
      prefix: generated.prefix,
      scopes,
      ...(extra.expiresAt === undefined ? {} : { expiresAt: extra.expiresAt }),
      ...(extra.revokedAt === undefined ? {} : { revokedAt: extra.revokedAt }),
      ...(extra.pageId === undefined
        ? {}
        : { pageScoped: true, pageScopes: { create: { documentId: extra.pageId } } }),
    },
  });
  secrets.push({ label: `token ${name}`, value: generated.secret });
  secrets.push({ label: `token hash ${name}`, value: generated.tokenHash });
  return generated.secret;
}

beforeAll(async () => {
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logLines.push(
        args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '),
      );
    });
  }
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'api', level: 'debug', destination: logSink }))
    .overrideProvider(MAILER)
    .useValue(mailer)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createApiAdapter(), {
    logger: false,
  });
  await configureApiHttp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  openApi = buildOpenApiDocument(app);

  // --- people ---
  const ownerId = await createUser('owner', 'ADMIN');
  const memberId = await createUser('member');
  const guestId = await createUser('guest');
  const granteeId = await createUser('grantee');
  const strangerId = await createUser('stranger');
  const disabledId = await createUser('disabled');

  for (const userId of [ownerId, memberId, disabledId]) {
    await prisma.account.create({
      data: { accountId: userId, providerId: 'credential', userId, password: PASSWORD_HASH },
    });
  }
  secrets.push({ label: 'password hash', value: PASSWORD_HASH });
  secrets.push({ label: 'password', value: PASSWORD });
  fixture.ownerId = ownerId;
  fixture.memberId = memberId;

  const workspace = await prisma.workspace.create({
    data: {
      name: 'Audit Bereich',
      slug: `audit-${randomBytes(4).toString('hex')}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: memberId, role: 'MEMBER' },
          { userId: guestId, role: 'GUEST' },
          { userId: disabledId, role: 'MEMBER' },
        ],
      },
    },
  });
  fixture.workspaceId = workspace.id;
  workspaceIds.push(workspace.id);
  const strangerWorkspace = await prisma.workspace.create({
    data: {
      name: 'Fremder Bereich',
      slug: `audit-x-${randomBytes(4).toString('hex')}`,
      members: { create: { userId: strangerId, role: 'OWNER' } },
    },
  });
  fixture.strangerWorkspaceId = strangerWorkspace.id;
  workspaceIds.push(strangerWorkspace.id);

  tokens.owner = await createToken(ownerId, 'owner full', ['read', 'write', 'admin']);
  tokens.member = await createToken(memberId, 'member', ['read', 'write']);
  tokens.guest = await createToken(guestId, 'guest', ['read', 'write']);
  tokens.grantee = await createToken(granteeId, 'grantee', ['read', 'write']);
  tokens.stranger = await createToken(strangerId, 'stranger', ['read', 'write', 'admin']);
  tokens.readToken = await createToken(ownerId, 'owner read', ['read']);
  tokens.revoked = await createToken(ownerId, 'owner revoked', ['read', 'write', 'admin'], {
    revokedAt: new Date(Date.now() - 60_000),
  });
  tokens.expired = await createToken(ownerId, 'owner expired', ['read', 'write', 'admin'], {
    expiresAt: new Date(Date.now() - 60_000),
  });
  tokens.disabled = await createToken(disabledId, 'disabled', ['read', 'write']);
  tokens.anonymous = null;

  // --- content, made through the API as its owner ---
  const secret = await call('owner', 'POST', `/api/workspaces/${fixture.workspaceId}/documents`, {
    title: 'Steuerunterlagen',
  });
  expect(secret.status).toBe(201);
  fixture.secretPageId = (secret.body as { id: string }).id;
  const shared = await call('owner', 'POST', `/api/workspaces/${fixture.workspaceId}/documents`, {
    title: 'Geteilte Seite',
  });
  expect(shared.status).toBe(201);
  fixture.sharedPageId = (shared.body as { id: string }).id;

  tokens.pageToken = await createToken(ownerId, 'owner page', ['read', 'write'], {
    pageId: fixture.sharedPageId,
  });

  const grant = await call('owner', 'POST', `/api/documents/${fixture.sharedPageId}/shares`, {
    kind: 'USER',
    email: (await prisma.user.findUniqueOrThrow({ where: { id: granteeId } })).email,
  });
  expect(grant.status).toBe(201);
  const link = await call('owner', 'POST', `/api/documents/${fixture.sharedPageId}/shares`, {
    kind: 'PUBLIC_LINK',
  });
  expect(link.status).toBe(201);
  fixture.linkToken = (link.body as { share: { token: string } }).share.token;
  expect(fixture.linkToken.length).toBeGreaterThan(10);

  const credential = await call(
    'owner',
    'PUT',
    `/api/workspaces/${fixture.workspaceId}/credentials/AI_OPENROUTER`,
    { secret: PROVIDER_KEY },
  );
  expect(credential.status).toBe(200);
  secrets.push({ label: 'provider key', value: PROVIDER_KEY });

  const invitation = await call(
    'owner',
    'POST',
    `/api/workspaces/${fixture.workspaceId}/invitations`,
    { email: `audit-invited-${randomBytes(4).toString('hex')}@exocortex.test` },
  );
  expect(invitation.status).toBe(201);

  await prisma.user.update({ where: { id: disabledId }, data: { disabledAt: new Date() } });

  const run = await prisma.aiRun.create({
    data: {
      workspaceId: fixture.workspaceId,
      documentId: fixture.secretPageId,
      createdById: ownerId,
      status: 'COMPLETED',
      provider: 'openrouter',
      model: 'audit/model',
      messages: [{ role: 'user', content: 'Was steht in den Steuerunterlagen?' }],
      resultText: 'Nichts für Fremde.',
    },
  });
  fixture.runId = run.id;
  const sharedRun = await prisma.aiRun.create({
    data: {
      kind: 'FILL',
      workspaceId: fixture.workspaceId,
      createdById: ownerId,
      status: 'COMPLETED',
      provider: 'openrouter',
      model: 'audit/model',
      messages: [],
    },
  });
  fixture.sharedRunId = sharedRun.id;

  const attachment = await prisma.attachment.create({
    data: {
      workspaceId: fixture.workspaceId,
      documentId: fixture.secretPageId,
      filename: 'bescheid.txt',
      mimeType: 'text/plain',
      byteSize: 20,
      storageKey: `audit/${randomBytes(8).toString('hex')}`,
      createdById: ownerId,
      extractedText: 'Steuerbescheid 2026',
      textStatus: 'READY',
    },
  });
  fixture.attachmentId = attachment.id;
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await app?.close();
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

// --- The contract walker ----------------------------------------------------

type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema | boolean;
  prefixItems?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $defs?: Record<string, JsonSchema>;
  const?: unknown;
  enum?: unknown[];
};

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function admits(schema: JsonSchema, value: unknown): boolean {
  if (schema.type === undefined) return true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const actual = jsonType(value);
  return types.includes(actual) || (actual === 'integer' && types.includes('number'));
}

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  const name = ref.replace(/^#\/\$defs\//, '');
  const target = root.$defs?.[name];
  if (target === undefined) throw new Error(`Unresolvable $ref ${ref}`);
  return target;
}

/**
 * The paths of every key in `value` its schema does not declare. Only keys:
 * whether a declared field has the right type is the contract's own business,
 * and the zod schema the route was written against already decides that on the
 * way out of a test of its own. What no type checker sees is a field the
 * service added to an object the controller passed straight through.
 */
function undeclaredKeys(
  schema: JsonSchema | boolean | undefined,
  value: unknown,
  at: string,
  root: JsonSchema,
): string[] {
  if (schema === undefined || typeof schema === 'boolean') return [];
  if (schema.$ref !== undefined) {
    return undeclaredKeys(resolveRef(root, schema.$ref), value, at, root);
  }
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches !== undefined) return undeclaredInBranches(branches, value, at, root);
  if (schema.allOf !== undefined)
    return undeclaredKeys(mergeAllOf(schema.allOf, root), value, at, root);
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      undeclaredKeys(schema.prefixItems?.[index] ?? schema.items, item, `${at}[${index}]`, root),
    );
  }
  if (value === null || typeof value !== 'object') return [];
  return undeclaredInObject(schema, value as Record<string, unknown>, at, root);
}

/** A union is satisfied by its best-fitting branch. */
function undeclaredInBranches(
  branches: JsonSchema[],
  value: unknown,
  at: string,
  root: JsonSchema,
): string[] {
  const fitting = branches.filter((branch) =>
    admits(branch.$ref === undefined ? branch : resolveRef(root, branch.$ref), value),
  );
  const results = (fitting.length > 0 ? fitting : branches).map((branch) =>
    undeclaredKeys(branch, value, at, root),
  );
  return results.reduce((best, next) => (next.length < best.length ? next : best));
}

function mergeAllOf(parts: JsonSchema[], root: JsonSchema): JsonSchema {
  const merged: JsonSchema = { type: 'object', properties: {}, additionalProperties: false };
  for (const part of parts) {
    const resolved = part.$ref === undefined ? part : resolveRef(root, part.$ref);
    Object.assign(merged.properties ?? {}, resolved.properties ?? {});
    if (resolved.additionalProperties !== false) merged.additionalProperties = undefined;
  }
  return merged;
}

function undeclaredInObject(
  schema: JsonSchema,
  value: Record<string, unknown>,
  at: string,
  root: JsonSchema,
): string[] {
  const found: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    const declared = schema.properties?.[key];
    if (declared !== undefined) {
      found.push(...undeclaredKeys(declared, child, `${at}.${key}`, root));
    } else if (schema.additionalProperties === false) {
      found.push(`${at}.${key}`);
    } else if (typeof schema.additionalProperties === 'object') {
      found.push(...undeclaredKeys(schema.additionalProperties, child, `${at}.${key}`, root));
    }
  }
  return found;
}

function declaredResponse(method: string, path: string, status: number): JsonSchema | undefined {
  const operation = (
    openApi.paths[path] as Record<string, { responses?: Record<string, unknown> }> | undefined
  )?.[method.toLowerCase()];
  const response = operation?.responses?.[String(status)] as
    { content?: Record<string, { schema?: JsonSchema }> } | undefined;
  return response?.content?.['application/json']?.schema;
}

// --- 1 and 2: who may read what, and nothing beyond the contract --------------

describe('response audit: access matrix and contracts', () => {
  for (const route of ROUTES) {
    for (const caller of CALLERS) {
      const expected: Expected | undefined = INVALID[caller] ?? route.expect[caller];
      const label = `GET ${route.path} as ${caller}`;
      it(label, async () => {
        const url = route.url(fixture);
        const { status, body } = await call(caller, 'GET', url);
        if (expected === 'denied') {
          expect([403, 404], `${label} answered ${status}`).toContain(status);
        } else if (expected !== undefined) {
          expect(status, `${label}`).toBe(expected);
        }
        if (status >= 400) {
          // Every refusal has the shared error shape and nothing else.
          expect(Object.keys(body as object).sort()).toEqual(
            expect.arrayContaining(['code', 'message']),
          );
          return;
        }
        const schema = declaredResponse('GET', route.path, status);
        expect(schema, `${route.path} declares no response contract`).toBeDefined();
        expect(undeclaredKeys(schema, body, '$', schema ?? {}), label).toEqual([]);
        route.check?.(caller, body, fixture);
      });
    }
  }

  it('answers a public link with exactly its contract', async () => {
    const { status, body } = await call('anonymous', 'GET', `/api/share/${fixture.linkToken}`);
    expect(status).toBe(200);
    const schema = declaredResponse('GET', '/api/share/{token}', status);
    expect(schema).toBeDefined();
    expect(undeclaredKeys(schema, body, '$', schema ?? {})).toEqual([]);
    expect(JSON.stringify(body)).not.toContain(fixture.secretPageId);
  });

  it('answers the MCP endpoint’s preflight with its own CORS rules', async () => {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/mcp',
      headers: { origin: 'https://client.example', 'access-control-request-method': 'POST' },
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-expose-headers']).toContain('Mcp-Session-Id');
  });

  it('refuses the MCP endpoint without a bearer credential', async () => {
    const { status } = await call('anonymous', 'POST', '/api/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(status).toBe(401);
  });
});

// --- 4: fields a client adds are not obeyed ----------------------------------

describe('response audit: tampered writes', () => {
  it('does not let a member promote themselves', async () => {
    const member = await prisma.apiToken.findFirstOrThrow({ where: { name: 'member' } });
    const { status } = await call(
      'member',
      'PATCH',
      `/api/workspaces/${fixture.workspaceId}/members/${member.userId}`,
      { role: 'OWNER' },
    );
    expect([403, 404]).toContain(status);
    const row = await prisma.workspaceMember.findFirstOrThrow({
      where: { workspaceId: fixture.workspaceId, userId: member.userId },
    });
    expect(row.role).toBe('MEMBER');
  });

  it('does not let a non-admin change a global role', async () => {
    const member = await prisma.apiToken.findFirstOrThrow({ where: { name: 'member' } });
    const { status } = await call('member', 'PATCH', `/api/admin/users/${member.userId}`, {
      role: 'admin',
    });
    expect(status).toBe(403);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } });
    expect(user.role).toBe('USER');
  });

  it('ignores ownership fields smuggled into a page update', async () => {
    const stranger = await prisma.apiToken.findFirstOrThrow({ where: { name: 'stranger' } });
    const { status } = await call('owner', 'PATCH', `/api/documents/${fixture.secretPageId}`, {
      title: 'Steuerunterlagen',
      workspaceId: fixture.strangerWorkspaceId,
      createdById: stranger.userId,
    });
    expect(status).toBeLessThan(500);
    const page = await prisma.document.findUniqueOrThrow({ where: { id: fixture.secretPageId } });
    expect(page.workspaceId).toBe(fixture.workspaceId);
    expect(page.createdById).not.toBe(stranger.userId);
  });

  it('does not let a page grantee with read access write the page', async () => {
    const { status } = await call('grantee', 'PATCH', `/api/documents/${fixture.sharedPageId}`, {
      title: 'Übernommen',
    });
    expect([403, 404]).toContain(status);
  });

  it('does not let a token mint a token wider than itself', async () => {
    const { status } = await call('member', 'POST', '/api/me/api-tokens', {
      name: 'wider',
      scopes: ['read', 'write', 'admin'],
    });
    expect(status).toBe(403);
  });

  it('classifies a request by the route that answers it, however its path is spelled', async () => {
    const { status } = await call('member', 'POST', '/api/me/%61pi-tokens', {
      name: 'spelled differently',
      scopes: ['read', 'write', 'admin'],
    });
    expect(status).toBe(403);
    expect(await prisma.apiToken.count({ where: { name: 'spelled differently' } })).toBe(0);
  });

  it('does not let a read-only token write', async () => {
    const { status } = await call(
      'readToken',
      'POST',
      `/api/workspaces/${fixture.workspaceId}/documents`,
      {
        title: 'Nicht erlaubt',
      },
    );
    expect(status).toBe(403);
  });

  it('does not let a guest share a page', async () => {
    const { status } = await call(
      'guest',
      'POST',
      `/api/documents/${fixture.sharedPageId}/shares`,
      {
        kind: 'PUBLIC_LINK',
      },
    );
    expect([403, 404]).toContain(status);
  });
});

// --- 5: what Better Auth answers under /api/auth --------------------------
// Better Auth's routes have no OpenAPI contract: the controller relays them
// verbatim. So the contract is written here, as the keys each answer may
// carry, and everything the library answers beyond them fails the test.

/** A key set an answer may carry; a nested shape for an object under a key. */
type Shape = { readonly [key: string]: true | Shape };

/** The keys of `value` its shape does not allow, as paths. Arrays are walked. */
function beyondShape(value: unknown, shape: Shape, at = '$'): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => beyondShape(item, shape, `${at}[${index}]`));
  }
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
    const allowed = shape[key];
    if (allowed === undefined) return [`${at}.${key}`];
    return allowed === true ? [] : beyondShape(child, allowed, `${at}.${key}`);
  });
}

const AUTH_USER: Shape = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  image: true,
  createdAt: true,
  updatedAt: true,
};
/**
 * A session as Better Auth reads it back to its own account. `token` is the
 * unsigned half of the session cookie: it is no credential on its own (the
 * cookie needs the signature, and no bearer plugin is installed), which the
 * block below proves rather than assumes.
 */
const AUTH_SESSION: Shape = {
  id: true,
  userId: true,
  token: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
  ipAddress: true,
  userAgent: true,
};
const AUTH_ANSWERS = {
  signIn: { redirect: true, url: true, token: true, user: AUTH_USER },
  session: { session: AUTH_SESSION, user: AUTH_USER },
  account: {
    id: true,
    accountId: true,
    providerId: true,
    userId: true,
    scopes: true,
    createdAt: true,
    updatedAt: true,
  },
  /** The public members of a JWK; `d`, `p`, `q` and the rest are private. */
  jwks: {
    keys: {
      kty: true,
      kid: true,
      alg: true,
      use: true,
      crv: true,
      x: true,
      y: true,
      n: true,
      e: true,
    },
  },
  /** An OAuth client read back: everything but its secret. */
  client: {
    client_id: true,
    client_secret_expires_at: true,
    client_id_issued_at: true,
    client_name: true,
    client_uri: true,
    logo_uri: true,
    tos_uri: true,
    policy_uri: true,
    contacts: true,
    scope: true,
    user_id: true,
    redirect_uris: true,
    post_logout_redirect_uris: true,
    token_endpoint_auth_method: true,
    grant_types: true,
    response_types: true,
    application_type: true,
    software_id: true,
    software_version: true,
    disabled: true,
    dpop_bound_access_tokens: true,
  },
  /** What the consent screen shows about the client asking. */
  publicClient: {
    client_id: true,
    client_name: true,
    client_uri: true,
    logo_uri: true,
    tos_uri: true,
    policy_uri: true,
    contacts: true,
    redirect_uris: true,
  },
  /** Better Auth's error shape and OAuth's. */
  error: { message: true, code: true, error: true, error_description: true },
} as const satisfies Record<string, Shape>;

interface AuthAnswer {
  status: number;
  body: unknown;
  text: string;
  cookies: string[];
}

/**
 * One request to Better Auth, the way the browser sends it: from the
 * deployment's own origin, with the session cookie when there is one. The
 * answer joins the scans of block 3 unless it is the one answer that hands a
 * secret out (`keep: false`).
 */
async function authCall(
  who: string,
  method: 'GET' | 'POST',
  url: string,
  options: { cookie?: string; payload?: unknown; form?: string; keep?: boolean } = {},
): Promise<AuthAnswer> {
  const headers: Record<string, string> = { origin: process.env.APP_URL ?? '' };
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  let payload: string | undefined;
  if (options.form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    payload = options.form;
  } else if (options.payload !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(options.payload);
  }
  const response = await app.inject({
    method,
    url,
    headers,
    ...(payload === undefined ? {} : { payload }),
  });
  if (options.keep !== false) {
    observed.push({ caller: who, method, url, status: response.statusCode, body: response.body });
  }
  let body: unknown = null;
  try {
    body = response.body.length > 0 ? (JSON.parse(response.body) as unknown) : null;
  } catch {
    body = response.body;
  }
  if (response.statusCode >= 400 && body !== null && typeof body === 'object') {
    expect(beyondShape(body, AUTH_ANSWERS.error), `${method} ${url} as ${who}`).toEqual([]);
  }
  const cookies = ([] as string[])
    .concat(response.headers['set-cookie'] ?? [])
    .map((cookie) => cookie.split(';')[0] ?? '');
  return { status: response.statusCode, body, text: response.body, cookies };
}

describe('response audit: Better Auth', () => {
  /** The cookie header of a signed-in browser, and its session token. */
  const sessions = {} as Record<'owner' | 'member', { cookie: string; token: string }>;
  const sessionTokens: string[] = [];
  let ownClientId = '';

  async function email(userId: string): Promise<string> {
    return (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email;
  }

  beforeAll(async () => {
    for (const [who, userId] of [
      ['owner', fixture.ownerId],
      ['member', fixture.memberId],
    ] as const) {
      const answer = await authCall(who, 'POST', '/api/auth/sign-in/email', {
        payload: { email: await email(userId), password: PASSWORD },
      });
      expect(answer.status, `sign-in as ${who}`).toBe(200);
      expect(beyondShape(answer.body, AUTH_ANSWERS.signIn)).toEqual([]);
      expect((answer.body as { user: { id: string } }).user.id).toBe(userId);
      const token = (answer.body as { token: string }).token;
      sessions[who] = { cookie: answer.cookies.join('; '), token };
      sessionTokens.push(token, ...answer.cookies);
    }
  });

  it('answers a refused sign-in alike, whatever was wrong', async () => {
    const disabled = await prisma.user.findFirstOrThrow({
      where: { id: { notIn: [fixture.ownerId, fixture.memberId] }, disabledAt: { not: null } },
    });
    const answers = [
      await authCall('anonymous', 'POST', '/api/auth/sign-in/email', {
        payload: { email: await email(fixture.ownerId), password: `${PASSWORD}-wrong` },
      }),
      await authCall('anonymous', 'POST', '/api/auth/sign-in/email', {
        payload: {
          email: `audit-nobody-${randomBytes(4).toString('hex')}@exocortex.test`,
          password: PASSWORD,
        },
      }),
      await authCall('anonymous', 'POST', '/api/auth/sign-in/email', {
        payload: { email: disabled.email, password: PASSWORD },
      }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(401);
      expect(answer.cookies.filter((cookie) => /session_token=[^;]+/.test(cookie))).toEqual([]);
    }
    // Wrong password and unknown address are one answer; a switched-off
    // account is refused too, and says no more than that.
    expect(answers[1]?.body).toEqual(answers[0]?.body);
    expect(Object.keys(answers[2]?.body as object).sort()).toEqual(['code', 'message']);
    const signUp = await authCall('anonymous', 'POST', '/api/auth/sign-up/email', {
      payload: { email: 'audit-new@exocortex.test', password: PASSWORD, name: 'Neu' },
    });
    expect(signUp.status).toBe(400);
    expect(await prisma.user.count({ where: { email: 'audit-new@exocortex.test' } })).toBe(0);
  });

  it('reads a session back to its own account and to nobody else', async () => {
    for (const who of ['owner', 'member'] as const) {
      const own = who === 'owner' ? fixture.ownerId : fixture.memberId;
      const other = who === 'owner' ? 'member' : 'owner';
      const session = await authCall(who, 'GET', '/api/auth/get-session', {
        cookie: sessions[who].cookie,
      });
      expect(session.status).toBe(200);
      expect(beyondShape(session.body, AUTH_ANSWERS.session)).toEqual([]);
      expect((session.body as { user: { id: string } }).user.id).toBe(own);

      const list = await authCall(who, 'GET', '/api/auth/list-sessions', {
        cookie: sessions[who].cookie,
      });
      expect(list.status).toBe(200);
      expect(beyondShape(list.body, AUTH_SESSION)).toEqual([]);
      const rows = list.body as { userId: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.userId === own)).toBe(true);
      for (const answer of [session, list]) {
        expect(answer.text).not.toContain(sessions[other].token);
      }

      const accounts = await authCall(who, 'GET', '/api/auth/list-accounts', {
        cookie: sessions[who].cookie,
      });
      expect(accounts.status).toBe(200);
      expect(beyondShape(accounts.body, AUTH_ANSWERS.account)).toEqual([]);
      expect((accounts.body as { userId: string }[]).every((row) => row.userId === own)).toBe(true);
    }

    const anonymous = await authCall('anonymous', 'GET', '/api/auth/get-session');
    expect(anonymous.status).toBe(200);
    expect(anonymous.body).toBeNull();
    for (const path of [
      'list-sessions',
      'list-accounts',
      'oauth2/get-clients',
      'oauth2/get-consents',
    ]) {
      expect((await authCall('anonymous', 'GET', `/api/auth/${path}`)).status, path).toBe(401);
    }
  });

  it('accepts a session token only inside its signed cookie', async () => {
    const raw = sessions.owner.token;
    for (const headers of [
      { authorization: `Bearer ${raw}` },
      { cookie: `exocortex.session_token=${raw}` },
    ]) {
      const response = await app.inject({ method: 'GET', url: '/api/session', headers });
      expect(response.statusCode).toBe(401);
    }
    const signed = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessions.owner.cookie },
    });
    expect(signed.statusCode).toBe(200);
  });

  it('publishes only the public half of its signing keys', async () => {
    const jwks = await authCall('anonymous', 'GET', '/api/auth/jwks');
    expect(jwks.status).toBe(200);
    expect(beyondShape(jwks.body, AUTH_ANSWERS.jwks)).toEqual([]);
    expect((jwks.body as { keys: unknown[] }).keys.length).toBeGreaterThan(0);
    for (const url of [
      '/api/auth/.well-known/oauth-authorization-server',
      '/api/auth/.well-known/openid-configuration',
      '/.well-known/oauth-protected-resource',
    ]) {
      expect((await authCall('anonymous', 'GET', url)).status, url).toBe(200);
    }
    // The `jwt` plugin's session JWT is not offered (docs/security.md).
    const token = await authCall('owner', 'GET', '/api/auth/token', {
      cookie: sessions.owner.cookie,
    });
    expect(token.status).toBe(404);
  });

  it('hands a client secret out once and never reads it back', async () => {
    const registered = await authCall('anonymous', 'POST', '/api/auth/oauth2/register', {
      payload: {
        redirect_uris: ['https://client.example/cb'],
        client_name: 'Audit confidential',
        token_endpoint_auth_method: 'client_secret_post',
      },
      keep: false,
    });
    expect(registered.status).toBe(201);
    const registeredSecret = (registered.body as { client_secret: string }).client_secret;
    expect(registeredSecret.length).toBeGreaterThan(10);
    secrets.push({ label: 'registered client secret', value: registeredSecret });

    const created = await authCall('owner', 'POST', '/api/auth/oauth2/create-client', {
      cookie: sessions.owner.cookie,
      payload: { redirect_uris: ['https://client.example/cb'], client_name: 'Audit owner client' },
      keep: false,
    });
    expect(created.status).toBe(201);
    const body = created.body as { client_id: string; client_secret: string };
    ownClientId = body.client_id;
    secrets.push({ label: 'created client secret', value: body.client_secret });

    const mine = await authCall('owner', 'GET', '/api/auth/oauth2/get-clients', {
      cookie: sessions.owner.cookie,
    });
    expect(mine.status).toBe(200);
    expect(beyondShape(mine.body, AUTH_ANSWERS.client)).toEqual([]);
    expect(mine.text).toContain(ownClientId);
    const one = await authCall(
      'owner',
      'GET',
      `/api/auth/oauth2/get-client?client_id=${ownClientId}`,
      {
        cookie: sessions.owner.cookie,
      },
    );
    expect(one.status).toBe(200);
    expect(beyondShape(one.body, AUTH_ANSWERS.client)).toEqual([]);

    const shown = await authCall(
      'member',
      'GET',
      `/api/auth/oauth2/public-client?client_id=${ownClientId}`,
      {
        cookie: sessions.member.cookie,
      },
    );
    expect(shown.status).toBe(200);
    expect(beyondShape(shown.body, AUTH_ANSWERS.publicClient)).toEqual([]);
    const anonymous = await authCall(
      'anonymous',
      'GET',
      `/api/auth/oauth2/public-client?client_id=${ownClientId}`,
    );
    expect(anonymous.status).toBe(401);
  });

  it('bounds open client registration in size, fields and rate', async () => {
    // Issue #421. Each case comes from an address of its own, which is what the
    // per-address limit counts by (nginx sets the header to the peer).
    async function register(
      address: string,
      payload: Record<string, unknown>,
      url = '/api/auth/oauth2/register',
    ): Promise<{ status: number; body: { error?: string; client_id?: string } }> {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: {
          origin: process.env.APP_URL ?? '',
          'content-type': 'application/json',
          'x-forwarded-for': address,
        },
        payload: JSON.stringify(payload),
      });
      return {
        status: response.statusCode,
        body: JSON.parse(response.body) as { error?: string; client_id?: string },
      };
    }
    const client = {
      redirect_uris: ['https://client.example/cb'],
      client_name: 'Audit bounded',
      token_endpoint_auth_method: 'none',
    };
    const before = await prisma.oauthClient.count();

    const oversized = { ...client, client_name: 'x'.repeat(OAUTH_CLIENT_REGISTRATION_MAX_BYTES) };
    expect((await register('198.51.100.1', oversized)).status).toBe(413);
    // Another spelling of the same endpoint meets the same bound.
    expect((await register('198.51.100.1', oversized, '/api/auth/oauth2/regist%65r')).status).toBe(
      413,
    );

    const tooLong = await register('198.51.100.2', { ...client, client_name: 'x'.repeat(201) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toBe('invalid_client_metadata');
    const tooMany = await register('198.51.100.2', {
      ...client,
      redirect_uris: Array.from({ length: 11 }, (_, index) => `https://client.example/${index}`),
    });
    expect(tooMany.status).toBe(400);
    expect(await prisma.oauthClient.count()).toBe(before);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await register('198.51.100.3', client)).status, `attempt ${attempt}`).toBe(201);
    }
    expect((await register('198.51.100.3', client)).status).toBe(429);
    // The limit is the address's, not everybody's.
    expect((await register('198.51.100.4', client)).status).toBe(201);
    expect(await prisma.oauthClient.count()).toBe(before + 11);
  });

  it("keeps another account's OAuth client out of reach", async () => {
    const cookie = sessions.member.cookie;
    const theirs = await authCall('member', 'GET', '/api/auth/oauth2/get-clients', { cookie });
    expect(theirs.status).toBe(200);
    expect(theirs.text).not.toContain(ownClientId);
    const one = await authCall(
      'member',
      'GET',
      `/api/auth/oauth2/get-client?client_id=${ownClientId}`,
      { cookie },
    );
    expect([401, 403, 404]).toContain(one.status);
    for (const [path, payload] of [
      [
        'oauth2/update-client',
        {
          client_id: ownClientId,
          update: { client_name: 'Übernommen', redirect_uris: ['https://elsewhere.example/cb'] },
        },
      ],
      ['oauth2/client/rotate-secret', { client_id: ownClientId }],
      ['oauth2/delete-client', { client_id: ownClientId }],
    ] as const) {
      const answer = await authCall('member', 'POST', `/api/auth/${path}`, { cookie, payload });
      expect([401, 403, 404], path).toContain(answer.status);
    }
    const row = await prisma.oauthClient.findFirstOrThrow({ where: { clientId: ownClientId } });
    expect(row.name).toBe('Audit owner client');
    expect(row.redirectUris).toEqual(['https://client.example/cb']);
  });

  it('refuses the OAuth endpoints that need a client or a token', async () => {
    const userinfo = await authCall('anonymous', 'GET', '/api/auth/oauth2/userinfo');
    expect(userinfo.status).toBe(401);
    const introspect = await authCall('anonymous', 'POST', '/api/auth/oauth2/introspect', {
      form: `token=${sessions.owner.token}`,
    });
    expect([400, 401]).toContain(introspect.status);
    const exchange = await authCall('anonymous', 'POST', '/api/auth/oauth2/token', {
      form: `grant_type=authorization_code&code=audit&client_id=${ownClientId}`,
    });
    expect([400, 401]).toContain(exchange.status);
  });

  it('answers a reset request alike for every address and keeps its link in the mail', async () => {
    const before = sentMail.length;
    const known = await authCall('anonymous', 'POST', '/api/auth/request-password-reset', {
      payload: { email: await email(fixture.ownerId), redirectTo: '/passwort-zuruecksetzen' },
    });
    const unknown = await authCall('anonymous', 'POST', '/api/auth/request-password-reset', {
      payload: { email: 'audit-nobody@exocortex.test', redirectTo: '/passwort-zuruecksetzen' },
    });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    const mails = sentMail.slice(before);
    expect(mails.map((mail) => mail.message.template)).toEqual(['PASSWORD_RESET']);
    const url = mails[0]?.message.url ?? '';
    const token = /reset-password\/([^?/]+)/.exec(url)?.[1] ?? '';
    expect(token.length).toBeGreaterThan(10);
    // The scans in block 3 look for it in every answer and log line.
    secrets.push({ label: 'password reset token', value: token });
  });

  it('ignores fields a client adds to its own account and session', async () => {
    const cookie = sessions.member.cookie;
    const update = await authCall('member', 'POST', '/api/auth/update-user', {
      cookie,
      payload: {
        name: 'Audit member',
        role: 'ADMIN',
        disabledAt: null,
        emailVerified: false,
        locale: 'xx',
        id: fixture.ownerId,
      },
    });
    expect(update.status).toBeLessThan(500);
    const member = await prisma.user.findUniqueOrThrow({ where: { id: fixture.memberId } });
    expect(member.role).toBe('USER');
    expect(member.emailVerified).toBe(true);
    expect(member.locale).toBeNull();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: fixture.ownerId } });
    expect(owner.name).not.toBe('Audit member');

    const changeEmail = await authCall('member', 'POST', '/api/auth/update-user', {
      cookie,
      payload: { email: `audit-taken-${randomBytes(4).toString('hex')}@exocortex.test` },
    });
    expect(changeEmail.status).toBe(400);

    const session = await authCall('member', 'POST', '/api/auth/update-session', {
      cookie,
      payload: { userId: fixture.ownerId, expiresAt: new Date(Date.now() + 1e12).toISOString() },
    });
    expect(session.status).toBeLessThan(500);
    const rows = await prisma.session.findMany({ where: { token: sessions.member.token } });
    expect(rows.map((row) => row.userId)).toEqual([fixture.memberId]);
    expect(rows[0]?.expiresAt.getTime()).toBeLessThan(Date.now() + 1e11);
  });

  it("cannot end another account's session", async () => {
    const answer = await authCall('member', 'POST', '/api/auth/revoke-session', {
      cookie: sessions.member.cookie,
      payload: { token: sessions.owner.token },
    });
    expect(answer.status).toBeLessThan(500);
    // Asked of the database: `get-session` would answer from the cookie
    // cache for a minute whatever happened to the row.
    expect(await prisma.session.count({ where: { token: sessions.owner.token } })).toBe(1);
  });

  it('ends its own session on sign-out', async () => {
    const answer = await authCall('member', 'POST', '/api/auth/sign-out', {
      cookie: sessions.member.cookie,
      payload: {},
    });
    expect(answer.status).toBe(200);
    expect(await prisma.session.count({ where: { token: sessions.member.token } })).toBe(0);
  });

  it('writes no session token or cookie into the log', () => {
    expect(sessionTokens.length).toBeGreaterThan(0);
    const leaks = sessionTokens.filter((token) => logLines.some((line) => line.includes(token)));
    expect(leaks).toEqual([]);
  });
});

// --- 3: no secret material, in any answer or any log line --------------------
// Last, so it sees every answer the blocks above provoked.

describe('response audit: secret material', () => {
  it('has seen enough answers to mean something', () => {
    expect(observed.length).toBeGreaterThan(ROUTES.length * CALLERS.length);
  });

  it('never answers with a secret-shaped field name', () => {
    const offending = observed.flatMap((entry) => {
      let body: unknown;
      try {
        body = JSON.parse(entry.body) as unknown;
      } catch {
        return [];
      }
      return secretKeys(body).map(
        (key) => `${entry.method} ${entry.url} as ${entry.caller}: ${key}`,
      );
    });
    expect(offending).toEqual([]);
  });

  it('never answers with a raw token, a token hash, a password hash or a stored key', () => {
    const leaks = observed.flatMap((entry) =>
      secrets
        .filter((secret) => entry.body.includes(secret.value))
        .map((secret) => `${entry.method} ${entry.url} as ${entry.caller}: ${secret.label}`),
    );
    expect(leaks).toEqual([]);
  });

  it('never writes one into the log', () => {
    expect(logLines.length).toBeGreaterThan(0);
    const leaks = secrets.flatMap((secret) =>
      logLines.some((line) => line.includes(secret.value)) ? [secret.label] : [],
    );
    expect(leaks).toEqual([]);
  });

  it('never writes a public link token into the log', () => {
    expect(logLines.filter((line) => line.includes(fixture.linkToken))).toEqual([]);
  });
});
