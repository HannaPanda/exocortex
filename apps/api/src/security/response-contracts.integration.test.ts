import { randomBytes } from 'node:crypto';

import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { type OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { generateApiToken } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppModule } from '../app.module';
import { LOGGER } from '../common/logger.provider';
import { buildOpenApiDocument, configureApiHttp, createApiAdapter } from '../http-app';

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
 * Four questions, each a describe block:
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
  caller: Caller;
  method: string;
  url: string;
  status: number;
  body: string;
}
const observed: Observed[] = [];

/** Values that must never leave the server, whoever asks. */
const secrets: { label: string; value: string }[] = [];

const PROVIDER_KEY = `sk-or-v1-${randomBytes(24).toString('hex')}`;
const PASSWORD_HASH = `planted-scrypt-${randomBytes(16).toString('hex')}:${randomBytes(32).toString('hex')}`;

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
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(LOGGER)
    .useValue(createLogger({ name: 'api', level: 'debug', destination: logSink }))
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

  await prisma.account.create({
    data: {
      accountId: ownerId,
      providerId: 'credential',
      userId: ownerId,
      password: PASSWORD_HASH,
    },
  });
  secrets.push({ label: 'password hash', value: PASSWORD_HASH });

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

/** Key names that are secret material by what they are called. */
const SECRET_KEY =
  /^(password|passwordHash|tokenHash|secretHash|.*Ciphertext|.*AuthTag|tokenIv|secretIv|encrypted.*|privateKey|clientSecret|accessToken|refreshToken|idToken)$/i;

function secretKeys(value: unknown, at = '$'): string[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => secretKeys(item, `${at}[${index}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(SECRET_KEY.test(key) ? [`${at}.${key}`] : []),
    ...secretKeys(child, `${at}.${key}`),
  ]);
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
