import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';

import { type MaintenanceContext } from './context';
import { pruneOauthClients } from './oauth-clients';

/**
 * The sweep that removes OAuth clients nobody used (issue #421), against a
 * real database. Open registration lets anybody create a client row; the
 * sweep may take the ones nothing ever came of for a week, and must never
 * take one a person connected, made in a session or switched off. A client
 * younger than a week stays unused or not, so a connector whose first consent
 * was broken off can still come back with its `client_id`; one on its consent
 * screen past that week is not protected (see `UNUSED_OAUTH_CLIENT_GRACE_MS`).
 */
const HOUR_MS = 60 * 60 * 1000;
const ago = (hours: number): Date => new Date(Date.now() - hours * HOUR_MS);

let prisma: PrismaClient;
let userId: string;
const created: string[] = [];

function context(): MaintenanceContext {
  return {
    prisma,
    payload: { task: 'prune-oauth-clients', correlationId: 'oauth-clients-test' },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    reportProgress: async () => {},
  } as unknown as MaintenanceContext;
}

async function client(
  label: string,
  data: { createdAt: Date; userId?: string; disabled?: boolean; skipConsent?: boolean },
): Promise<string> {
  const clientId = `${label}-${randomUUID()}`;
  await prisma.oauthClient.create({
    data: {
      clientId,
      name: label,
      redirectUris: ['https://client.example/cb'],
      createdAt: data.createdAt,
      ...(data.userId === undefined ? {} : { userId: data.userId }),
      ...(data.disabled === undefined ? {} : { disabled: data.disabled }),
      ...(data.skipConsent === undefined ? {} : { skipConsent: data.skipConsent }),
    },
  });
  created.push(clientId);
  return clientId;
}

async function remaining(): Promise<string[]> {
  const rows = await prisma.oauthClient.findMany({
    where: { clientId: { in: created } },
    select: { clientId: true },
  });
  return rows.map((row) => row.clientId).sort();
}

beforeAll(async () => {
  loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const user = await prisma.user.create({
    data: {
      email: `oauth-clients-${randomUUID()}@exocortex.test`,
      name: 'Verbindet',
      emailVerified: true,
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.oauthClient.deleteMany({ where: { clientId: { in: created } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('prune-oauth-clients', () => {
  it('removes the clients nothing ever came of, and only those', async () => {
    const unused = await client('unused', { createdAt: ago(24 * 8) });
    const unusedLong = await client('unused-long', { createdAt: ago(24 * 90) });
    const fresh = await client('fresh', { createdAt: ago(2) });
    // Two days unused: a connector that broke off its first consent and will
    // come back with the same registration.
    const returning = await client('returning', { createdAt: ago(24 * 2) });

    const consented = await client('consented', { createdAt: ago(24 * 10) });
    await prisma.oauthConsent.create({
      data: { clientId: consented, userId, scopes: ['openid'] },
    });
    const refreshed = await client('refreshed', { createdAt: ago(24 * 10) });
    await prisma.oauthRefreshToken.create({
      data: {
        token: `refresh-${randomUUID()}`,
        clientId: refreshed,
        userId,
        scopes: ['openid'],
        // Expired and withdrawn long ago: it still says somebody connected it.
        expiresAt: ago(24),
        revoked: ago(30),
      },
    });
    const tokened = await client('tokened', { createdAt: ago(24 * 10) });
    await prisma.oauthAccessToken.create({
      data: {
        token: `access-${randomUUID()}`,
        clientId: tokened,
        userId,
        scopes: ['openid'],
        expiresAt: ago(40),
      },
    });
    const own = await client('own', { createdAt: ago(24 * 10), userId });
    const disabled = await client('disabled', { createdAt: ago(24 * 10), disabled: true });
    const trusted = await client('trusted', { createdAt: ago(24 * 10), skipConsent: true });

    await pruneOauthClients(context());

    const kept = [fresh, returning, consented, refreshed, tokened, own, disabled, trusted].sort();
    expect(await remaining()).toEqual(kept);
    expect(
      await prisma.oauthClient.count({ where: { clientId: { in: [unused, unusedLong] } } }),
    ).toBe(0);

    // A second run finds nothing more to do.
    await pruneOauthClients(context());
    expect(await remaining()).toEqual(kept);
  });
});
