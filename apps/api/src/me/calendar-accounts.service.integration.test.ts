import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decryptCredential, WorkspaceAccessService } from '@exocortex/auth';
import { type FetchLike } from '@exocortex/calendar';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { calendarSecretPurpose } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { CalendarAccountsService } from './calendar-accounts.service';

/**
 * A person's own calendar connections against the real database (issue #379,
 * ADR-109). The CalDAV server is a scripted fake: what is worth proving here
 * is what gets stored, what never comes back, and who may change what.
 */
loadDotEnv();

const deploymentKey = randomBytes(32);
const PASSWORD = 'sehr-geheimes-passwort';
const BASE_URL = 'https://cloud.example.org/remote.php/dav/';

const PRINCIPAL = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop>
<d:current-user-principal><d:href>/p/</d:href></d:current-user-principal></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
const HOME = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/p/</d:href>
<d:propstat><d:prop><c:calendar-home-set><d:href>/c/</d:href></c:calendar-home-set></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
const COLLECTIONS = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/c/main/</d:href>
<d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Termine</d:displayname>
<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

/** Answers discovery for the right password and 401 for any other. */
const fakeServer: FetchLike = async (url, init) => {
  const expected = `Basic ${Buffer.from(`anna:${PASSWORD}`).toString('base64')}`;
  if (init.headers.authorization !== expected) return { status: 401, text: async () => '' };
  const body = url.endsWith('/p/') ? HOME : url.endsWith('/c/') ? COLLECTIONS : PRINCIPAL;
  return { status: 207, text: async () => body };
};

let prisma: PrismaClient;
let service: CalendarAccountsService;
const enqueued: unknown[] = [];
let userId: string;
let otherUserId: string;
let workspaceId: string;
let deploymentAccountId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const env = { CREDENTIAL_ENCRYPTION_KEY: deploymentKey.toString('base64') } as unknown as ApiEnv;
  const queues = {
    async enqueue(_name: string, payload: unknown) {
      enqueued.push(payload);
    },
  } as unknown as QueueRegistry;
  service = new CalendarAccountsService(
    prisma,
    env,
    createLogger({ name: 'calendar-accounts-test', level: 'silent' }),
    queues,
    fakeServer,
    new WorkspaceAccessService(prisma),
  );

  const suffix = Date.now().toString(36);
  const [user, other] = await Promise.all([
    prisma.user.create({
      data: { email: `cal-${suffix}@exocortex.test`, name: 'Anna', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `cal-other-${suffix}@exocortex.test`, name: 'Ben', emailVerified: true },
    }),
  ]);
  userId = user.id;
  otherUserId = other.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Kalender ${suffix}`,
      slug: `kalender-${suffix}`,
      members: { create: [{ userId, role: 'MEMBER' }] },
    },
  });
  workspaceId = workspace.id;
  const deployment = await prisma.calendarAccount.create({
    data: {
      workspaceId,
      userId,
      provider: 'CALDAV',
      displayName: 'Server',
      username: 'server@example.org',
      credentialRef: 'TEST_CALDAV_PASSWORD',
    },
  });
  deploymentAccountId = deployment.id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  await prisma.$disconnect();
});

describe('CalendarAccountsService (issue #379)', () => {
  it('tests a connection without storing anything and names a wrong password', async () => {
    const good = await service.test({ baseUrl: BASE_URL, username: 'anna', password: PASSWORD });
    expect(good).toEqual({
      ok: true,
      problem: null,
      calendars: [{ name: 'Termine', component: 'VEVENT' }],
    });
    const bad = await service.test({ baseUrl: BASE_URL, username: 'anna', password: 'falsch' });
    expect(bad).toEqual({ ok: false, problem: 'auth', calendars: [] });
    expect(await prisma.calendarAccount.count({ where: { userId } })).toBe(1);
  });

  it('refuses to store a connection that does not work', async () => {
    await expect(
      service.connect(userId, {
        workspaceId,
        baseUrl: BASE_URL,
        username: 'anna',
        password: 'falsch',
      }),
    ).rejects.toMatchObject({ code: 'calendar_connection_failed', details: { problem: 'auth' } });
  });

  it('stores the password encrypted under owner, address and login and never answers with it', async () => {
    enqueued.length = 0;
    const { account } = await service.connect(userId, {
      workspaceId,
      baseUrl: BASE_URL,
      username: 'anna',
      password: PASSWORD,
    });
    expect(account).toMatchObject({ source: 'personal', username: 'anna', baseUrl: BASE_URL });
    expect(JSON.stringify(account)).not.toContain(PASSWORD);
    expect(enqueued).toEqual([
      expect.objectContaining({ accountId: account.id, mode: 'discover' }),
    ]);

    const row = await prisma.calendarAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(row.credentialRef).toBeNull();
    expect(row.secretCiphertext).not.toContain(PASSWORD);
    expect(
      decryptCredential({
        key: deploymentKey,
        purpose: calendarSecretPurpose({ userId, baseUrl: BASE_URL, username: 'anna' }),
        record: {
          ciphertext: row.secretCiphertext!,
          iv: row.secretIv!,
          authTag: row.secretAuthTag!,
          keyVersion: row.secretKeyVersion!,
        },
      }),
    ).toBe(PASSWORD);

    const listed = await service.list(userId);
    expect(listed.accounts.map((entry) => entry.source).sort()).toEqual(['deployment', 'personal']);
    expect(JSON.stringify(listed)).not.toContain(PASSWORD);
    // Nobody else sees it, or can touch it.
    expect((await service.list(otherUserId)).accounts).toEqual([]);
    await expect(service.disconnect(otherUserId, account.id)).rejects.toMatchObject({
      code: 'calendar_account_not_found',
    });
  });

  it('renames without the password, but changes nothing about where it goes without it', async () => {
    const { accounts } = await service.list(userId);
    const own = accounts.find((entry) => entry.source === 'personal')!;
    const renamed = await service.update(userId, own.id, { displayName: 'Mein Kalender' });
    expect(renamed.account.displayName).toBe('Mein Kalender');

    // The schema refuses an address without a password; the service never
    // re-encrypts the old one for a new address either.
    await expect(
      service.update(userId, own.id, {
        baseUrl: 'https://cloud.example.org/remote.php/dav/',
        password: 'falsch',
      }),
    ).rejects.toMatchObject({ code: 'calendar_connection_failed' });
  });

  it("leaves the deployment's own account alone and keeps the mirrors on disconnect", async () => {
    await expect(
      service.update(userId, deploymentAccountId, { displayName: 'x' }),
    ).rejects.toMatchObject({ code: 'calendar_account_managed_by_deployment' });
    await expect(service.disconnect(userId, deploymentAccountId)).rejects.toMatchObject({
      code: 'calendar_account_managed_by_deployment',
    });

    const own = (await service.list(userId)).accounts.find((entry) => entry.source === 'personal')!;
    const result = await service.disconnect(userId, own.id);
    expect(result).toEqual({ deleted: true, keptDocumentIds: [] });
    expect(await prisma.calendarAccount.findUnique({ where: { id: own.id } })).toBeNull();
  });
});
