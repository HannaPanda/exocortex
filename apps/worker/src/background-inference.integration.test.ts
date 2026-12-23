import { randomBytes } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { encryptCredential } from '@exocortex/auth';
import { loadDotEnv, type WorkerEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  automationInferencePolicy,
  BACKGROUND_INFERENCE_PURPOSES,
  INFERENCE_POLICIES,
  sharedInferencePolicy,
  USER_CONNECTION_PURPOSES,
} from '@exocortex/contracts';
import { createPrismaClient, type OpsRecorder, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { createRunProviders, providerWithKey } from './run-provider';

/**
 * Isolation of a person's own key from work they did not ask for in person
 * (issue #406, stage 3; ADR-129), against the real database.
 *
 * Alice brings her own OpenRouter key. No background job (memory, overview
 * pages, checkpoint summaries, decisions, embeddings, the PDF reader) and no
 * automation in a workspace Bob is also a member of may ever send it: the
 * requests are caught at `fetch` and their bearer token is what is checked,
 * so the assertion is about what would have left the process, not about
 * what a function returned. The keys are placeholders no provider accepts.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'worker-test', level: 'silent' });
const encryptionKey = randomBytes(32);
const deploymentSecret = 'test-deployment-key-0406';
const aliceSecret = 'test-alice-own-key-0406';
const aliceSyntheticSecret = 'test-synthetic-key';

const env = {
  AI_PROVIDER: 'openrouter',
  OPENROUTER_API_KEY: deploymentSecret,
  OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1',
  CLINE_API_KEY: 'test-cline-key-0406',
  CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString('base64'),
  APP_URL: 'https://exocortex.test',
} as unknown as WorkerEnv;

const ops: OpsRecorder = {
  modelNotCovered: () => undefined,
  modelUnavailable: () => undefined,
  modelAnswered: () => undefined,
  fellBack: () => undefined,
  memoryJobFailed: () => undefined,
} as unknown as OpsRecorder;

let prisma: PrismaClient;
let aliceId: string;
let bobId: string;
let sharedWorkspaceId: string;
let personalWorkspaceId: string;
let aliceRouterId: string;
const sent: string[] = [];
const counted: { purpose: string; ownKey: boolean }[] = [];

function providers() {
  return createRunProviders({
    prisma,
    env,
    logger,
    ops,
    providerRoutingFor: async () => ({}),
    deploymentOpenRouter: providerWithKey(env, logger, deploymentSecret, async () => ({}), ops),
    fallbackEnabled: async () => false,
    charge: (purpose, ownKey) => () => void counted.push({ purpose, ownKey }),
  });
}

async function storeOwnKey(provider: 'openrouter' | 'synthetic', secret: string): Promise<string> {
  const record = encryptCredential({
    key: encryptionKey,
    purpose: aiConnectionSecretPurpose({
      scope: 'USER',
      ownerUserId: aliceId,
      workspaceId: null,
      provider,
    }),
    plaintext: secret,
  });
  const row = await prisma.aiProviderConnection.create({
    data: {
      scope: 'USER',
      ownerUserId: aliceId,
      provider,
      label: `Alice ${provider}`,
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
      secretBinding: 'CONNECTION',
      hint: secret.slice(-4),
      purposes: [...USER_CONNECTION_PURPOSES],
    },
  });
  return row.id;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [alice, bob, shared, personal] = await Promise.all([
    prisma.user.create({
      data: { email: `bg-alice-${suffix}@exocortex.test`, name: 'Alice', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `bg-bob-${suffix}@exocortex.test`, name: 'Bob', emailVerified: true },
    }),
    prisma.workspace.create({ data: { name: `Geteilt ${suffix}`, slug: `bg-shared-${suffix}` } }),
    prisma.workspace.create({ data: { name: `Alice ${suffix}`, slug: `bg-alice-${suffix}` } }),
  ]);
  aliceId = alice.id;
  bobId = bob.id;
  sharedWorkspaceId = shared.id;
  personalWorkspaceId = personal.id;
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: sharedWorkspaceId, userId: aliceId, role: 'OWNER' },
      { workspaceId: sharedWorkspaceId, userId: bobId, role: 'MEMBER' },
      { workspaceId: personalWorkspaceId, userId: aliceId, role: 'OWNER' },
    ],
  });
  aliceRouterId = await storeOwnKey('openrouter', aliceSecret);
  await storeOwnKey('synthetic', aliceSyntheticSecret);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      sent.push(headers.get('authorization') ?? '');
      return Response.json({
        id: 'gen-test',
        model: 'test/model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }),
  );
});

afterEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.aiProviderConnection.deleteMany({ where: { ownerUserId: aliceId } });
  await prisma.workspace.deleteMany({
    where: { id: { in: [sharedWorkspaceId, personalWorkspaceId] } },
  });
  await prisma.user.deleteMany({ where: { id: { in: [aliceId, bobId] } } });
  await prisma.$disconnect();
});

const ask = {
  messages: [{ role: 'user' as const, content: 'Hallo' }],
  model: 'test/model',
  correlationId: 'test-0406',
};

describe('background work never spends a person’s own key', () => {
  // The PDF reader builds its own client and writes its own row.
  it.each(BACKGROUND_INFERENCE_PURPOSES.filter((purpose) => purpose !== 'extraction'))(
    'sends %s with the deployment key, even when the call names Alice',
    async (purpose) => {
      const { backgroundProvider } = providers();
      counted.length = 0;
      await backgroundProvider(purpose).generate(ask);
      await backgroundProvider(purpose, {
        workspaceId: sharedWorkspaceId,
        principal: { kind: 'user', userId: aliceId },
      }).generate(ask);
      expect(sent).toEqual([`Bearer ${deploymentSecret}`, `Bearer ${deploymentSecret}`]);
      expect(counted).toEqual([
        { purpose, ownKey: false },
        { purpose, ownKey: false },
      ]);
    },
  );

  it('resolves the embedding, decision and PDF keys to the deployment, never to Alice', async () => {
    const { aiKeyFor } = providers();
    for (const purpose of ['embedding', 'decision', 'extraction'] as const) {
      const key = await aiKeyFor(null, { purpose, principal: { kind: 'user', userId: aliceId } });
      expect(key).toMatchObject({ apiKey: deploymentSecret, usedOwnKey: false });
    }
  });

  it('refuses Alice’s connection for background work even when it is named', async () => {
    const { aiKeyFor } = providers();
    await expect(
      aiKeyFor(personalWorkspaceId, {
        purpose: 'memory',
        principal: { kind: 'user', userId: aliceId },
        connectionId: aliceRouterId,
      }),
    ).rejects.toMatchObject({ code: 'scope_not_allowed' });
  });
});

describe('an automation', () => {
  it("in a workspace Bob is a member of never sends Alice's key", async () => {
    const { backgroundProvider } = providers();
    const scope = automationInferencePolicy({
      ownerUserId: aliceId,
      memberUserIds: [aliceId, bobId],
    });
    await backgroundProvider('automation', { workspaceId: sharedWorkspaceId, ...scope }).generate(
      ask,
    );
    expect(sent).toEqual([`Bearer ${deploymentSecret}`]);
  });

  it("in Alice's own workspace is paid by Alice's own connection", async () => {
    const { backgroundProvider } = providers();
    const scope = automationInferencePolicy({ ownerUserId: aliceId, memberUserIds: [aliceId] });
    await backgroundProvider('automation', { workspaceId: personalWorkspaceId, ...scope }).generate(
      ask,
    );
    expect(sent).toEqual([`Bearer ${aliceSecret}`]);
    expect(counted.at(-1)).toEqual({ purpose: 'automation', ownKey: true });
  });

  it("filling a column automatically in a shared workspace never reaches Alice's key", async () => {
    const { providerFor } = providers();
    const resolved = await providerFor(sharedWorkspaceId, 'openrouter', 'fill', {
      principal: { kind: 'user', userId: aliceId },
      model: 'test/model',
      policy: sharedInferencePolicy(INFERENCE_POLICIES.fill),
    });
    await resolved.provider.generate(ask);
    expect(sent).toEqual([`Bearer ${deploymentSecret}`]);
    expect(resolved.primary?.scope).toBe('SYSTEM');
  });
});

describe('the companions of a personal run', () => {
  it('leave a companion out rather than reaching a shared key', async () => {
    // Alice's run on her own Synthetic connection, without an OpenRouter
    // connection of hers: the run's companions have nobody to pay them.
    await prisma.aiProviderConnection.update({
      where: { id: aliceRouterId },
      data: { status: 'DISABLED' },
    });
    try {
      const { providerFor } = providers();
      const resolved = await providerFor(personalWorkspaceId, 'synthetic', 'chat', {
        principal: { kind: 'user', userId: aliceId },
        model: 'synthetic/deepseek-v4.1-flash-1214',
      });
      expect(resolved.primary).toMatchObject({ scope: 'USER', provider: 'synthetic' });
      expect(resolved.openRouter).toBeUndefined();
      expect(resolved.key.apiKey).toBe('');
      expect(resolved.key.apiKey).not.toBe(deploymentSecret);
    } finally {
      await prisma.aiProviderConnection.update({
        where: { id: aliceRouterId },
        data: { status: 'ACTIVE' },
      });
    }
  });

  it("pays a personal run's companions with Alice's own OpenRouter connection", async () => {
    const { providerFor } = providers();
    const resolved = await providerFor(personalWorkspaceId, 'synthetic', 'title', {
      principal: { kind: 'user', userId: aliceId },
      model: 'synthetic/deepseek-v4.1-flash-1214',
    });
    expect(resolved.key).toMatchObject({ apiKey: aliceSecret, usedOwnKey: true });
    await resolved.openRouter?.generate(ask);
    expect(sent).toEqual([`Bearer ${aliceSecret}`]);
  });

  it("gives a picture of a run Alice's own connection pays to nobody else", async () => {
    const run = await prisma.aiRun.create({
      data: {
        workspaceId: personalWorkspaceId,
        createdById: aliceId,
        status: 'COMPLETED',
        provider: 'synthetic',
        model: 'synthetic/deepseek-v4.1-flash-1214',
        messages: [],
        connectionId: 'alice-pinned',
      },
    });
    await prisma.aiProviderConnection.update({
      where: { id: aliceRouterId },
      data: { status: 'DISABLED' },
    });
    try {
      const { companionKeyFor } = providers();
      expect(
        await companionKeyFor(personalWorkspaceId, {
          purpose: 'image',
          principal: { kind: 'user', userId: aliceId },
          anchorRunId: run.id,
        }),
      ).toBeNull();
    } finally {
      await prisma.aiProviderConnection.update({
        where: { id: aliceRouterId },
        data: { status: 'ACTIVE' },
      });
      await prisma.aiRun.delete({ where: { id: run.id } });
    }
  });
});
