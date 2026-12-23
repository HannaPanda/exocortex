import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEmbeddingClient, createKeyedEmbeddingProvider } from '@exocortex/ai';
import {
  embeddingWorkspaceFor,
  encryptCredential,
  loadSpeechGate,
  loadTranscriptionGate,
  workspacesWithoutEmbedding,
} from '@exocortex/auth';
import { loadDotEnv, type WorkerEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  BACKGROUND_INFERENCE_PURPOSES,
  INFERENCE_POLICIES,
  INFERENCE_PURPOSES,
  type InferencePrincipal,
  type InferencePurpose,
  resolveSettings,
  USER_CONNECTION_PURPOSES,
  WORKSPACE_CONNECTION_PURPOSES,
} from '@exocortex/contracts';
import { createPrismaClient, type OpsRecorder, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { createWorkspaceDecisions } from './decision-workers';
import { createRunProviders, providerWithKey } from './run-provider';

/**
 * Where `ai.deploymentKeyAllowed` is off, no call leaves with the deployment's
 * key (issue #418, ADR-156), against the real database and over every purpose
 * the resolver knows.
 *
 * Requests are caught at `fetch` and judged by their bearer token, so the
 * assertion is about what would have left the process. Three workspaces:
 * `bare` has no key, `keyed` has one of its own, and `open` is an ordinary
 * one, which has to go on exactly as before. The keys are placeholders.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'worker-test', level: 'silent' });
const encryptionKey = randomBytes(32);
const deploymentSecret = 'test-deployment-key-0418';
const clineSecret = 'test-cline-key-0418';
const workspaceSecret = 'test-workspace-key-0418';
const aliceSecret = 'test-alice-own-key-0418';

const env = {
  AI_PROVIDER: 'openrouter',
  OPENROUTER_API_KEY: deploymentSecret,
  OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1',
  CLINE_API_KEY: clineSecret,
  CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString('base64'),
  APP_URL: 'https://exocortex.test',
} as unknown as WorkerEnv;

const ops = {
  modelNotCovered: () => undefined,
  modelUnavailable: () => undefined,
  modelAnswered: () => undefined,
  fellBack: () => undefined,
  memoryJobFailed: () => undefined,
} as unknown as OpsRecorder;

let prisma: PrismaClient;
let aliceId: string;
let bobId: string;
let bare: string;
let keyed: string;
let open: string;
const sent: string[] = [];

const ask = {
  messages: [{ role: 'user' as const, content: 'Hallo' }],
  model: 'test/model',
  correlationId: 'test-0418',
};

const providers = () =>
  createRunProviders({
    prisma,
    env,
    logger,
    ops,
    providerRoutingFor: async () => ({}),
    deploymentOpenRouter: providerWithKey(env, logger, deploymentSecret, async () => ({}), ops),
    fallbackEnabled: async () => true,
    charge: () => () => undefined,
  });

const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'answered',
    (error: unknown) => (error as { code?: string }).code,
  );

async function storeKey(
  owner: { scope: 'USER'; ownerUserId: string } | { scope: 'WORKSPACE'; workspaceId: string },
  secret: string,
): Promise<void> {
  const ownerUserId = owner.scope === 'USER' ? owner.ownerUserId : null;
  const workspaceId = owner.scope === 'WORKSPACE' ? owner.workspaceId : null;
  const record = encryptCredential({
    key: encryptionKey,
    purpose: aiConnectionSecretPurpose({
      scope: owner.scope,
      ownerUserId,
      workspaceId,
      provider: 'openrouter',
    }),
    plaintext: secret,
  });
  await prisma.aiProviderConnection.create({
    data: {
      scope: owner.scope,
      ownerUserId,
      workspaceId,
      provider: 'openrouter',
      label: 'Test',
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
      secretBinding: 'CONNECTION',
      hint: secret.slice(-4),
      purposes: [
        ...(owner.scope === 'USER' ? USER_CONNECTION_PURPOSES : WORKSPACE_CONNECTION_PURPOSES),
      ],
    },
  });
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const person = (name: string) =>
    prisma.user.create({
      data: { email: `nokey-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
    });
  const workspace = (name: string) =>
    prisma.workspace.create({ data: { name, slug: `nokey-${name}-${suffix}` } });
  const [alice, bob] = await Promise.all([person('alice'), person('bob')]);
  aliceId = alice.id;
  bobId = bob.id;
  bare = (await workspace('bare')).id;
  keyed = (await workspace('keyed')).id;
  open = (await workspace('open')).id;
  await prisma.workspaceMember.createMany({
    data: [bare, keyed, open].flatMap((workspaceId) => [
      { workspaceId, userId: aliceId, role: 'OWNER' as const },
      { workspaceId, userId: bobId, role: 'MEMBER' as const },
    ]),
  });
  await prisma.workspaceSetting.createMany({
    data: [bare, keyed].map((workspaceId) => ({
      workspaceId,
      key: 'ai.deploymentKeyAllowed',
      value: false,
    })),
  });
  await storeKey({ scope: 'WORKSPACE', workspaceId: keyed }, workspaceSecret);
  await storeKey({ scope: 'USER', ownerUserId: aliceId }, aliceSecret);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get('authorization') ?? '');
      if (url.includes('/embeddings')) {
        return Response.json({ data: [{ index: 0, embedding: [1, 0] }], usage: {} });
      }
      return Response.json({
        id: 'gen-test',
        model: 'test/model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }),
  );
});

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.aiProviderConnection.deleteMany({
    where: { OR: [{ ownerUserId: aliceId }, { workspaceId: keyed }] },
  });
  await prisma.workspace.deleteMany({ where: { id: { in: [bare, keyed, open] } } });
  await prisma.user.deleteMany({ where: { id: { in: [aliceId, bobId] } } });
  await prisma.$disconnect();
});

const isBackground = (purpose: InferencePurpose): boolean =>
  (BACKGROUND_INFERENCE_PURPOSES as readonly string[]).includes(purpose);
const SIDE_PURPOSES = ['checkpoint', 'memory', 'overview'] as const;

describe('a workspace without a key', () => {
  it.each([...INFERENCE_PURPOSES])('sends nothing for %s, whoever asks', async (purpose) => {
    const { aiKeyFor, providerFor } = providers();
    const principals: InferencePrincipal[] = [
      { kind: 'user', userId: bobId },
      { kind: 'system' },
      { kind: 'unattributed' },
    ];
    for (const principal of principals) {
      for (const provider of purpose === 'speech'
        ? ['elevenlabs' as const]
        : (['openrouter', 'cline'] as const)) {
        // A caller that names its own scopes gets no further than one that does not.
        for (const policy of [undefined, INFERENCE_POLICIES[purpose], ['SYSTEM' as const]]) {
          expect(
            await codeOf(aiKeyFor(bare, { purpose, provider, principal, policy })),
            `${purpose} on ${provider} as ${principal.kind}`,
          ).toMatch(/^(deployment_key_not_allowed|principal_required)$/);
        }
      }
      if (purpose !== 'speech') {
        const identity = { principal, model: 'test/model' };
        const refused = providerFor(bare, 'openrouter', purpose, identity).then((run) =>
          run.provider.generate(ask),
        );
        expect(await codeOf(refused)).toMatch(/^(deployment_key_not_allowed|principal_required)$/);
      }
    }
    expect(sent).toEqual([]);
  });

  it.each(SIDE_PURPOSES)('leaves %s to rest', async (purpose) => {
    const { backgroundProvider } = providers();
    const provider = backgroundProvider(purpose, { workspaceId: bare });
    expect(await codeOf(provider.generate(ask))).toBe('deployment_key_not_allowed');
    expect(sent).toEqual([]);
  });

  it('is searched by its words alone, and nobody judges its files', async () => {
    expect(await embeddingWorkspaceFor(prisma, [bare], true)).toBeNull();
    expect(await embeddingWorkspaceFor(prisma, [open, bare], true)).toBeNull();
    const without = await workspacesWithoutEmbedding(prisma, true);
    expect(without).toContain(bare);
    expect(without).not.toContain(keyed);
    expect(without).not.toContain(open);

    const decisions = createWorkspaceDecisions(env, logger, {
      keyFor: async (workspaceId) =>
        (
          await providers().aiKeyFor(workspaceId, {
            purpose: 'decision',
            principal: { kind: 'system' },
          })
        ).apiKey,
      charge: () => () => undefined,
    });
    expect(await decisions(bare)).toBeNull();
    expect(await decisions(keyed)).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it('says for voice and reading aloud that a key is missing', async () => {
    const { settings } = resolveSettings({
      rows: [
        { key: 'ai.transcriptionAllowed', value: true },
        { key: 'ai.transcriptionEnabled', value: true },
        { key: 'ai.speechAllowed', value: true },
        { key: 'ai.deploymentKeyAllowed', value: false },
      ],
    });
    const voice = await loadTranscriptionGate(prisma, {
      userId: bobId,
      workspaceId: bare,
      settings,
    });
    expect(voice).toMatchObject({ payer: { scope: null, refusal: 'deployment_key_not_allowed' } });
    const speech = await loadSpeechGate(prisma, { userId: bobId, workspaceId: bare, settings });
    expect(speech).toMatchObject({ blockedBy: 'own_key_required' });
  });
});

describe('a key of one’s own', () => {
  it.each(INFERENCE_PURPOSES.filter((purpose) => purpose !== 'speech'))(
    'pays %s with the workspace’s, a person’s only for what they asked',
    async (purpose) => {
      const { aiKeyFor } = providers();
      const shared = await aiKeyFor(keyed, {
        purpose,
        principal: isBackground(purpose) ? { kind: 'system' } : { kind: 'user', userId: bobId },
      });
      expect(shared.apiKey).toBe(workspaceSecret);

      const alice = { purpose, principal: { kind: 'user' as const, userId: aliceId } };
      expect((await aiKeyFor(keyed, alice)).apiKey).toBe(
        isBackground(purpose) ? workspaceSecret : aliceSecret,
      );
      // Without a workspace key the work rests rather than reach for Alice's.
      if (isBackground(purpose)) {
        expect(await codeOf(aiKeyFor(bare, alice))).toBe('deployment_key_not_allowed');
      } else {
        expect((await aiKeyFor(bare, alice)).apiKey).toBe(aliceSecret);
      }
    },
  );

  it('sends the workspace’s key with background work and with its embeddings', async () => {
    const { aiKeyFor, backgroundProvider } = providers();
    for (const purpose of SIDE_PURPOSES) {
      await backgroundProvider(purpose, { workspaceId: keyed }).generate(ask);
    }
    const client = createEmbeddingClient({
      local: null,
      openrouter: createKeyedEmbeddingProvider({
        providerId: 'openrouter',
        logger,
        appUrl: env.APP_URL,
        baseUrl: env.OPENROUTER_BASE_URL,
        configured: true,
        keyFor: async (workspaceId) => {
          const key = await aiKeyFor(workspaceId, {
            purpose: 'embedding',
            principal: { kind: 'system' },
          });
          return { apiKey: key.apiKey, ownKey: key.usedOwnKey };
        },
        onCharge: () => () => undefined,
      }),
    });
    expect(await embeddingWorkspaceFor(prisma, [open, keyed], true)).toBe(keyed);
    await client?.embed({
      texts: ['a'],
      model: 'test/embed',
      correlationId: 'c',
      workspaceId: keyed,
    });
    expect(sent).toHaveLength(SIDE_PURPOSES.length + 1);
    expect(new Set(sent)).toEqual(new Set([`Bearer ${workspaceSecret}`]));
  });
});

describe('the switch itself', () => {
  it('leaves an installation that never touched it as it was', async () => {
    const { aiKeyFor, backgroundProvider } = providers();
    for (const purpose of INFERENCE_PURPOSES.filter((entry) => entry !== 'speech')) {
      const key = await aiKeyFor(open, { purpose, principal: { kind: 'user', userId: bobId } });
      expect(key.apiKey, purpose).toBe(deploymentSecret);
    }
    await backgroundProvider('memory', { workspaceId: open }).generate(ask);
    expect(sent).toEqual([`Bearer ${deploymentSecret}`]);
  });

  it('cannot be switched on by a workspace against the deployment', () => {
    const { settings } = resolveSettings({
      rows: [{ key: 'ai.deploymentKeyAllowed', value: false }],
      workspaceRows: [{ key: 'ai.deploymentKeyAllowed', value: true }],
    });
    expect(settings['ai.deploymentKeyAllowed']).toBe(false);
  });
});
