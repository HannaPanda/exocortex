import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';

import { pruneAppSignIns } from './app-sign-ins';
import { type MaintenanceContext } from './context';

/**
 * The sweep of the native apps' sign-in (issue #437), against a real
 * database: it ends a device that can no longer refresh, deletes what has
 * expired and old revoked devices, and leaves everything a live device still
 * needs. Synthetic rows of one throwaway account; the sweep reads across the
 * whole table, so every assertion is about this account's rows only.
 */
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ago = (ms: number): Date => new Date(Date.now() - ms);
const ahead = (ms: number): Date => new Date(Date.now() + ms);

let prisma: PrismaClient;
let userId = '';
const logged: Record<string, unknown>[] = [];

function context(): MaintenanceContext {
  return {
    prisma,
    payload: { task: 'prune-app-sign-ins', correlationId: 'app-sign-ins-test' },
    logger: {
      info: (_message: string, fields: Record<string, unknown>) => {
        logged.push(fields);
      },
      warn: () => undefined,
      error: () => undefined,
    },
    reportProgress: async () => {},
  } as unknown as MaintenanceContext;
}

async function device(name: string, revokedAt: Date | null = null): Promise<string> {
  const row = await prisma.appDevice.create({
    data: {
      userId,
      clientId: 'exocortex-android',
      name,
      scopes: ['app'],
      ...(revokedAt === null ? {} : { revokedAt, revokedReason: 'person' }),
    },
  });
  return row.id;
}

async function refreshToken(deviceId: string, expiresAt: Date): Promise<string> {
  const row = await prisma.appRefreshToken.create({
    data: { deviceId, tokenHash: `test-${randomUUID()}`, expiresAt },
  });
  return row.id;
}

async function accessToken(deviceId: string, expiresAt: Date): Promise<string> {
  const row = await prisma.appAccessToken.create({
    data: { deviceId, tokenHash: `test-${randomUUID()}`, expiresAt },
  });
  return row.id;
}

async function decisionChallenge(deviceId: string, expiresAt: Date): Promise<string> {
  const row = await prisma.appDecisionChallenge.create({
    data: {
      challengeHash: `test-${randomUUID()}`,
      userId,
      deviceId,
      subjectKind: 'attention',
      attentionItemId: 'test-attention-item',
      decision: 'answer',
      pages: [],
      expiresAt,
    },
  });
  return row.id;
}

async function code(expiresAt: Date): Promise<string> {
  const row = await prisma.appAuthorizationCode.create({
    data: {
      codeHash: `test-${randomUUID()}`,
      userId,
      clientId: 'exocortex-android',
      redirectUri: 'io.github.hannapanda.exocortex:/oauth2redirect',
      codeChallenge: 'x'.repeat(43),
      deviceName: 'Testtelefon',
      scopes: ['app'],
      expiresAt,
    },
  });
  return row.id;
}

beforeAll(async () => {
  loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const user = await prisma.user.create({
    data: {
      email: `app-sign-ins-${randomUUID()}@exocortex.test`,
      name: 'App-Aufräumen',
      emailVerified: true,
    },
  });
  userId = user.id;
});

afterAll(async () => {
  // Devices, codes and tokens go with the account by cascade.
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('prune-app-sign-ins', () => {
  it('ends dead devices, deletes what expired, and keeps what a live device needs', async () => {
    const live = await device('Lebt');
    const liveRefresh = await refreshToken(live, ahead(10 * DAY_MS));
    const spentRefresh = await refreshToken(live, ago(HOUR_MS));
    const liveAccess = await accessToken(live, ahead(10 * 60 * 1000));
    const expiredAccess = await accessToken(live, ago(HOUR_MS));

    const dead = await device('Schublade');
    const deadRefresh = await refreshToken(dead, ago(DAY_MS));

    const spentChallenge = await decisionChallenge(live, ago(60 * 1000));
    const openChallenge = await decisionChallenge(live, ahead(60 * 1000));

    const oldCode = await code(ago(2 * DAY_MS));
    const recentCode = await code(ago(HOUR_MS));
    const openCode = await code(ahead(60 * 1000));

    const longRevoked = await device('Längst abgemeldet', ago(100 * DAY_MS));
    const recentlyRevoked = await device('Neulich abgemeldet', ago(10 * DAY_MS));

    await pruneAppSignIns(context());

    const devices = await prisma.appDevice.findMany({
      where: { userId },
      select: { id: true, revokedAt: true, revokedReason: true },
    });
    const byId = new Map(devices.map((row) => [row.id, row]));
    expect(byId.get(live)?.revokedAt).toBeNull();
    expect(byId.get(dead)?.revokedReason).toBe('expired');
    expect(byId.has(longRevoked)).toBe(false);
    expect(byId.has(recentlyRevoked)).toBe(true);

    const refreshIds = (
      await prisma.appRefreshToken.findMany({
        where: { id: { in: [liveRefresh, spentRefresh, deadRefresh] } },
        select: { id: true },
      })
    ).map((row) => row.id);
    expect(refreshIds).toEqual([liveRefresh]);
    const accessIds = (
      await prisma.appAccessToken.findMany({
        where: { id: { in: [liveAccess, expiredAccess] } },
        select: { id: true },
      })
    ).map((row) => row.id);
    expect(accessIds).toEqual([liveAccess]);
    const codeIds = (
      await prisma.appAuthorizationCode.findMany({
        where: { id: { in: [oldCode, recentCode, openCode] } },
        select: { id: true },
      })
    )
      .map((row) => row.id)
      .sort();
    expect(codeIds).toEqual([recentCode, openCode].sort());
    // A decision's challenge nobody signed in time (issue #438).
    const challengeIds = (
      await prisma.appDecisionChallenge.findMany({
        where: { id: { in: [spentChallenge, openChallenge] } },
        select: { id: true },
      })
    ).map((row) => row.id);
    expect(challengeIds).toEqual([openChallenge]);

    // Counts only: no id, no name, no account in the log line.
    const line = logged.at(-1) ?? {};
    expect(Object.keys(line).sort()).toEqual(
      [
        'accessTokens',
        'codes',
        'decisionChallenges',
        'devices',
        'endedDevices',
        'refreshTokens',
      ].sort(),
    );
    for (const value of Object.values(line)) expect(typeof value).toBe('number');
  });
});
