import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encryptCredential, workspaceAllowsProvider } from '@exocortex/auth';
import { loadDotEnv, type WorkerEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  type EmbeddingInput,
  PROVIDER_ALLOW_SETTINGS,
  USER_CONNECTION_PURPOSES,
  wordEmbeddingInput,
} from '@exocortex/contracts';
import {
  createPrismaClient,
  type EmbeddingClient,
  HybridSearchAdapter,
  PostgresSearchAdapter,
  type PrismaClient,
} from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { AiConnectionRefusedError, createAiKeyResolver } from './ai-key';

/**
 * Stage 4 of issue #406 (ADR-129) against the real database: two people in
 * one workspace, each with a key of their own, asked for in parallel; the
 * lists of allowed providers on both levels; and that no refusal writes a key
 * into the log.
 *
 * The encryption key is a fixture and the provider keys are placeholders no
 * provider would accept.
 */
loadDotEnv();

const encryptionKey = randomBytes(32);
const ANNA_SECRET = 'test-anna-own-key-0001';
const BERT_SECRET = 'test-bert-own-key-0002';
const DEPLOYMENT_SECRET = 'test-deployment-key-0003';

/** Every line the resolver logs, as the deployment would write it. */
const lines: string[] = [];
const logger: Logger = createLogger({
  name: 'inference-privacy-test',
  level: 'trace',
  destination: { write: (line: string) => lines.push(line) },
});

const env = {
  OPENROUTER_API_KEY: DEPLOYMENT_SECRET,
  CLINE_API_KEY: '',
  CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString('base64'),
} as unknown as WorkerEnv;

let prisma: PrismaClient;
let shared: string;
let other: string;
let anna: string;
let bert: string;

async function ownConnection(userId: string, secret: string): Promise<string> {
  const record = encryptCredential({
    key: encryptionKey,
    purpose: aiConnectionSecretPurpose({
      scope: 'USER',
      ownerUserId: userId,
      workspaceId: null,
      provider: 'openrouter',
    }),
    plaintext: secret,
  });
  const row = await prisma.aiProviderConnection.create({
    data: {
      scope: 'USER',
      ownerUserId: userId,
      provider: 'openrouter',
      label: 'Eigener Schlüssel',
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
  const [a, b] = await Promise.all([
    prisma.user.create({
      data: { email: `inf-anna-${suffix}@exocortex.test`, name: 'Anna', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `inf-bert-${suffix}@exocortex.test`, name: 'Bert', emailVerified: true },
    }),
  ]);
  anna = a.id;
  bert = b.id;
  const [one, two] = await Promise.all([
    prisma.workspace.create({ data: { name: `Inf ${suffix}`, slug: `inf-${suffix}` } }),
    prisma.workspace.create({ data: { name: `Inf B ${suffix}`, slug: `inf-b-${suffix}` } }),
  ]);
  shared = one.id;
  other = two.id;
  await Promise.all([ownConnection(anna, ANNA_SECRET), ownConnection(bert, BERT_SECRET)]);
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [shared, other] } } });
  await prisma.user.deleteMany({ where: { id: { in: [anna, bert] } } });
  await prisma.$disconnect();
});

describe('two people, one workspace, their own keys (issue #406, stage 4)', () => {
  it('pays every one of many interleaved calls with the asking person’s own key', async () => {
    const aiKeyFor = createAiKeyResolver({ prisma, env, logger });
    const askers = Array.from({ length: 24 }, (_, index) => (index % 2 === 0 ? anna : bert));
    const keys = await Promise.all(
      askers.map((userId) =>
        aiKeyFor(shared, {
          purpose: 'chat',
          provider: 'openrouter',
          principal: { kind: 'user', userId },
        }),
      ),
    );
    keys.forEach((key, index) => {
      const asker = askers[index];
      expect(key.apiKey).toBe(asker === anna ? ANNA_SECRET : BERT_SECRET);
      expect(key.connection).toMatchObject({ scope: 'USER', ownerUserId: asker });
    });
  });

  it('never pays a background call of the workspace with either person’s key', async () => {
    const aiKeyFor = createAiKeyResolver({ prisma, env, logger });
    const key = await aiKeyFor(shared, {
      purpose: 'embedding',
      principal: { kind: 'system' },
    });
    expect(key.apiKey).toBe(DEPLOYMENT_SECRET);
    expect(key.connection?.scope).toBe('SYSTEM');
  });
});

describe('the lists of allowed providers, asked on every call', () => {
  it("refuses Anna's call to a provider she does not allow, and leaves Bert's alone", async () => {
    const aiKeyFor = createAiKeyResolver({ prisma, env, logger });
    await prisma.user.update({ where: { id: anna }, data: { aiProviderAllowlist: ['synthetic'] } });
    try {
      const refused = await aiKeyFor(shared, {
        purpose: 'chat',
        provider: 'openrouter',
        principal: { kind: 'user', userId: anna },
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(AiConnectionRefusedError);
      expect((refused as AiConnectionRefusedError).code).toBe('provider_not_allowed_person');

      const berts = await aiKeyFor(shared, {
        purpose: 'chat',
        provider: 'openrouter',
        principal: { kind: 'user', userId: bert },
      });
      expect(berts.apiKey).toBe(BERT_SECRET);
    } finally {
      await prisma.user.update({ where: { id: anna }, data: { aiProviderAllowlist: [] } });
    }
  });

  it("refuses a workspace's content to a provider it switched off, the deployment's key included", async () => {
    const aiKeyFor = createAiKeyResolver({ prisma, env, logger });
    await prisma.workspaceSetting.create({
      data: { workspaceId: shared, key: PROVIDER_ALLOW_SETTINGS.openrouter, value: false },
    });
    try {
      for (const request of [
        { purpose: 'chat' as const, principal: { kind: 'user' as const, userId: bert } },
        { purpose: 'embedding' as const, principal: { kind: 'system' as const } },
      ]) {
        const refused = await aiKeyFor(shared, { ...request, provider: 'openrouter' }).then(
          () => null,
          (error: unknown) => error,
        );
        expect((refused as AiConnectionRefusedError).code).toBe('provider_not_allowed_workspace');
      }
      expect(await workspaceAllowsProvider(prisma, shared, 'openrouter')).toBe(false);
      // Another workspace is untouched.
      expect(await workspaceAllowsProvider(prisma, other, 'openrouter')).toBe(true);
    } finally {
      await prisma.workspaceSetting.deleteMany({ where: { workspaceId: shared } });
    }
  });

  it('embeds nothing of a workspace that does not allow the provider, and keeps its full text', async () => {
    await prisma.workspaceSetting.create({
      data: { workspaceId: shared, key: PROVIDER_ALLOW_SETTINGS.openrouter, value: false },
    });
    const embed = vi.fn();
    const embeddings = {
      embed,
      prepare: (input: EmbeddingInput) => wordEmbeddingInput(input, 'plain').slice(0, 24_000),
      dimensions: 1536,
    } as unknown as EmbeddingClient;
    const search = new HybridSearchAdapter({
      prisma,
      keyword: new PostgresSearchAdapter(prisma),
      embeddings,
      options: async () => ({ model: 'test/embedding', weight: 0.5 }) as never,
      logger,
      semanticAllowed: (workspaceId) => workspaceAllowsProvider(prisma, workspaceId, 'openrouter'),
    });
    try {
      const written = await search.writeEmbeddings(
        [
          {
            documentId: 'not-a-page',
            workspaceId: shared,
            title: 'Vertraulich',
            plainText: 'Inhalt, der den Anbieter nie erreichen darf.',
            archivedAt: null,
          },
        ],
        'test/embedding',
      );
      expect(written).toBe(0);
      expect(embed).not.toHaveBeenCalled();
      const hits = await search.search({
        workspaceId: shared,
        query: 'Vertraulich',
        limit: 5,
        includeArchived: false,
      });
      expect(Array.isArray(hits)).toBe(true);
      expect(embed).not.toHaveBeenCalled();
    } finally {
      await prisma.workspaceSetting.deleteMany({ where: { workspaceId: shared } });
    }
  });
});

describe('no key in the log', () => {
  it('writes neither person’s key nor the deployment’s in any line logged above', () => {
    const log = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [ANNA_SECRET, BERT_SECRET, DEPLOYMENT_SECRET]) {
      expect(log).not.toContain(secret);
    }
  });
});
