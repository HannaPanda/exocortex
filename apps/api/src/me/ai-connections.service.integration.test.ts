import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { decryptCredential, pinChatConnection } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { aiConnectionSecretPurpose, USER_CONNECTION_PURPOSES } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AppError } from '../common/app-error';

import { AiConnectionsService, type AiProviderKeyCheck } from './ai-connections.service';

/**
 * A person's own AI provider connections against the real database (issue
 * #406, stage 2, ADR-129). The provider check is a double: what is worth
 * proving here is what is stored, what never comes back, and that another
 * person reaches nothing of it, whatever they name.
 */
loadDotEnv();

const deploymentKey = randomBytes(32);
// Placeholders no provider would accept.
const SECRET = 'test-personal-openrouter-key-0001';
const SYNTHETIC_SECRET = 'test-personal-synthetic-key-0002';

const checked: { provider: string; apiKey: string }[] = [];
const checkKey: AiProviderKeyCheck = vi.fn(async (input: { provider: string; apiKey: string }) => {
  checked.push({ provider: input.provider, apiKey: input.apiKey });
  return {
    ok: true,
    problem: null,
    quota: { unit: 'requests', limit: 135, used: 1, remaining: 134, renewsAt: null },
  } as const;
});

let prisma: PrismaClient;
let service: AiConnectionsService;
let anna: { userId: string; sessionId: string };
let bert: { userId: string; sessionId: string };
let annaRun: { userId: string; sessionId: string };
let workspaceId: string;

function expectCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
}

async function refusal(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected a refusal');
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const env = { CREDENTIAL_ENCRYPTION_KEY: deploymentKey.toString('base64') } as unknown as ApiEnv;
  service = new AiConnectionsService(
    prisma,
    env,
    createLogger({ name: 'ai-connections-test', level: 'silent' }),
    checkKey,
  );
  const suffix = Date.now().toString(36);
  const [first, second, workspace] = await Promise.all([
    prisma.user.create({
      data: { email: `ai-conn-anna-${suffix}@exocortex.test`, name: 'Anna', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `ai-conn-bert-${suffix}@exocortex.test`, name: 'Bert', emailVerified: true },
    }),
    prisma.workspace.create({ data: { name: `AiConn ${suffix}`, slug: `ai-conn-${suffix}` } }),
  ]);
  anna = { userId: first.id, sessionId: `session-${suffix}-a` };
  bert = { userId: second.id, sessionId: `session-${suffix}-b` };
  annaRun = { userId: first.id, sessionId: `service:run-${suffix}` };
  workspaceId = workspace.id;
  // Bert is an owner of the workspace both of them work in: a role reaches
  // nothing of Anna's.
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId, userId: first.id, role: 'MEMBER' },
      { workspaceId, userId: second.id, role: 'OWNER' },
    ],
  });
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [anna.userId, bert.userId] } } });
  await prisma.$disconnect();
});

describe('a personal connection (issue #406)', () => {
  it('stores the key bound to its owner and never answers with it', async () => {
    const { connection } = await service.create(anna, { provider: 'openrouter', secret: SECRET });
    expect(connection).toMatchObject({
      provider: 'openrouter',
      label: 'OpenRouter',
      status: 'ACTIVE',
      hint: '0001',
      // Everything a person asks for, since stage 3 (issue #406).
      purposes: [...USER_CONNECTION_PURPOSES],
    });
    expect(JSON.stringify(connection)).not.toContain(SECRET);
    expect(JSON.stringify(await service.list(anna.userId))).not.toContain(SECRET);

    const row = await prisma.aiProviderConnection.findUniqueOrThrow({
      where: { id: connection.id },
    });
    expect(row).toMatchObject({ scope: 'USER', ownerUserId: anna.userId, workspaceId: null });
    expect(row.secretCiphertext).not.toContain(SECRET);
    expect(
      decryptCredential({
        key: deploymentKey,
        purpose: aiConnectionSecretPurpose({
          scope: 'USER',
          ownerUserId: anna.userId,
          workspaceId: null,
          provider: 'openrouter',
        }),
        record: {
          ciphertext: row.secretCiphertext ?? '',
          iv: row.secretIv ?? '',
          authTag: row.secretAuthTag ?? '',
          keyVersion: row.secretKeyVersion ?? 0,
        },
      }),
    ).toBe(SECRET);
  });

  it('lets nobody else read, change, test, order or delete it, whatever their role', async () => {
    const own = (await service.list(anna.userId)).connections[0];
    if (own === undefined) throw new Error('expected a connection');
    expect((await service.list(bert.userId)).connections).toEqual([]);

    expectCode(await refusal(service.update(bert, own.id, { status: 'DISABLED' })), 'not_found');
    expectCode(await refusal(service.remove(bert.userId, own.id)), 'not_found');
    checked.length = 0;
    expectCode(await refusal(service.testStored(bert, own.id)), 'not_found');
    expect(checked).toEqual([]);
    expectCode(
      await refusal(service.setRoute(bert.userId, 'chat', { connectionIds: [own.id] })),
      'ai_connection_route_invalid',
    );
    // Nothing changed for Anna.
    expect((await service.list(anna.userId)).connections[0]).toMatchObject({ status: 'ACTIVE' });
  });

  it('never queues Bert’s run against Anna’s connection', async () => {
    expect(
      await pinChatConnection(prisma, {
        userId: bert.userId,
        workspaceId,
        provider: 'openrouter',
      }),
    ).toBeNull();
    const own = (await service.list(anna.userId)).connections[0];
    expect(
      await pinChatConnection(prisma, {
        userId: anna.userId,
        workspaceId,
        provider: 'openrouter',
      }),
    ).toBe(own?.id);
  });

  it('refuses a key handed in or tested by a run of the built-in AI', async () => {
    expectCode(
      await refusal(service.create(annaRun, { provider: 'synthetic', secret: SYNTHETIC_SECRET })),
      'ai_connection_secret_from_run',
    );
    expectCode(
      await refusal(service.test(annaRun, { provider: 'synthetic', secret: SYNTHETIC_SECRET })),
      'ai_connection_secret_from_run',
    );
    const own = (await service.list(anna.userId)).connections[0];
    if (own === undefined) throw new Error('expected a connection');
    expectCode(await refusal(service.testStored(annaRun, own.id)), 'ai_connection_secret_from_run');
    expectCode(
      await refusal(service.update(annaRun, own.id, { secret: SYNTHETIC_SECRET })),
      'ai_connection_secret_from_run',
    );
  });

  it('tests the stored key for its owner only, and answers with the quota, not the key', async () => {
    const own = (await service.list(anna.userId)).connections[0];
    if (own === undefined) throw new Error('expected a connection');
    checked.length = 0;
    const result = await service.testStored(anna, own.id);
    expect(checked).toEqual([{ provider: 'openrouter', apiKey: SECRET }]);
    expect(result).toMatchObject({ ok: true, quota: { limit: 135 } });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('keeps an order of the owner’s own connections and drops a deleted one from it', async () => {
    const { connection: synthetic } = await service.create(anna, {
      provider: 'synthetic',
      secret: SYNTHETIC_SECRET,
      label: 'Abo',
    });
    const openrouter = (await service.list(anna.userId)).connections.find(
      (entry) => entry.provider === 'openrouter',
    );
    if (openrouter === undefined) throw new Error('expected a connection');
    await service.setRoute(anna.userId, 'chat', {
      connectionIds: [synthetic.id, openrouter.id],
    });
    expectCode(
      await refusal(
        service.setRoute(anna.userId, 'chat', { connectionIds: [synthetic.id, synthetic.id] }),
      ),
      'ai_connection_route_invalid',
    );

    await service.remove(anna.userId, synthetic.id);
    const after = await service.list(anna.userId);
    expect(after.routes).toEqual([{ purpose: 'chat', connectionIds: [openrouter.id] }]);
    expect(after.connections.map((entry) => entry.id)).toEqual([openrouter.id]);
  });

  it('switches a connection off and on, and a replaced key starts unused', async () => {
    const own = (await service.list(anna.userId)).connections[0];
    if (own === undefined) throw new Error('expected a connection');
    await prisma.aiProviderConnection.update({
      where: { id: own.id },
      data: { lastUsedAt: new Date() },
    });
    const off = await service.update(anna, own.id, { status: 'DISABLED' });
    expect(off.connection.status).toBe('DISABLED');
    expect(off.connection.statusChangedAt).not.toBeNull();
    const replaced = await service.update(anna, own.id, {
      status: 'ACTIVE',
      secret: 'test-personal-openrouter-key-0009',
    });
    expect(replaced.connection).toMatchObject({ status: 'ACTIVE', hint: '0009', lastUsedAt: null });
  });
});
