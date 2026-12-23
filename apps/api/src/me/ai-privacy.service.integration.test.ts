import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { PROVIDER_ALLOW_SETTINGS } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { AiUsageService } from '../admin/ai-usage.service';
import { buildRunInspection } from '../ai/run-inspection';
import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import { SettingsService } from '../platform/settings.service';

import { AiPrivacyService } from './ai-privacy.service';

/**
 * Stage 4 of issue #406 (ADR-129) against the real database: usage by the
 * connection that paid, who may see which line of it, and the lists of
 * allowed providers.
 *
 * Two people in one workspace, each with a connection of their own, and a
 * second workspace only one of them belongs to. The fixture runs live in the
 * year 2001 so the aggregation cannot meet a real run.
 */
loadDotEnv();

const FROM = new Date('2001-03-01T00:00:00.000Z');
const TO = new Date('2001-03-05T00:00:00.000Z');
// Placeholders no provider would accept; they must appear in no answer.
const ANNA_SECRET = 'test-anna-secret-key-0001';
const BERT_SECRET = 'test-bert-secret-key-0002';

let prisma: PrismaClient;
let privacy: AiPrivacyService;
let usage: AiUsageService;
let anna: string;
let bert: string;
let shared: string;
let annasOwn: string;
let annaConnection: string;
let bertConnection: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const logger = createLogger({ name: 'ai-privacy-test', level: 'silent' });
  privacy = new AiPrivacyService(
    prisma,
    new WorkspaceAccessService(prisma),
    new SettingsService(prisma, logger, new OutboxService(prisma, logger)),
  );
  usage = new AiUsageService(prisma);

  const suffix = Date.now().toString(36);
  const [a, b] = await Promise.all([
    prisma.user.create({
      data: { email: `privacy-anna-${suffix}@exocortex.test`, name: 'Anna', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `privacy-bert-${suffix}@exocortex.test`, name: 'Bert', emailVerified: true },
    }),
  ]);
  anna = a.id;
  bert = b.id;
  const [sharedWorkspace, annaWorkspace] = await Promise.all([
    prisma.workspace.create({
      data: {
        name: `Privacy ${suffix}`,
        slug: `privacy-${suffix}`,
        members: {
          create: [
            { userId: anna, role: 'OWNER' },
            { userId: bert, role: 'MEMBER' },
          ],
        },
      },
    }),
    prisma.workspace.create({
      data: {
        name: `Privacy Anna ${suffix}`,
        slug: `privacy-anna-${suffix}`,
        members: { create: [{ userId: anna, role: 'OWNER' }] },
      },
    }),
  ]);
  shared = sharedWorkspace.id;
  annasOwn = annaWorkspace.id;

  // The ciphertext is not what is tested here; a row that looks stored is enough,
  // and its "ciphertext" is the placeholder so a leak would be visible.
  const own = (ownerUserId: string, label: string, secret: string) =>
    prisma.aiProviderConnection.create({
      data: {
        scope: 'USER',
        ownerUserId,
        provider: 'openrouter',
        label,
        secretCiphertext: secret,
        secretIv: 'iv',
        secretAuthTag: 'tag',
        secretKeyVersion: 1,
        secretBinding: 'CONNECTION',
        hint: secret.slice(-4),
        purposes: ['chat'],
      },
    });
  const [annaRow, bertRow] = await Promise.all([
    own(anna, 'Annas Schlüssel', ANNA_SECRET),
    own(bert, 'Berts Schlüssel', BERT_SECRET),
  ]);
  annaConnection = annaRow.id;
  bertConnection = bertRow.id;

  const run = (createdById: string, extra: Record<string, unknown>) => ({
    workspaceId: shared,
    createdById,
    provider: 'openrouter',
    model: 'test/model',
    messages: [],
    status: 'COMPLETED' as const,
    inputTokens: 100,
    outputTokens: 10,
    providerCostMicroUsd: 1_000,
    createdAt: new Date('2001-03-02T12:00:00.000Z'),
    ...extra,
  });
  await prisma.aiRun.createMany({
    data: [
      run(anna, { connectionId: annaConnection, billingScope: 'USER', routingReason: 'policy' }),
      run(anna, { connectionId: annaConnection, billingScope: 'USER', routingReason: 'explicit' }),
      run(bert, { connectionId: bertConnection, billingScope: 'USER', routingReason: 'policy' }),
      run(anna, {
        connectionId: 'aic_system_openrouter',
        billingScope: 'SYSTEM',
        routingReason: 'policy',
      }),
      // An old row: nobody recorded who paid.
      run(bert, { provider: 'mock' }),
    ],
  });
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [shared, annasOwn] } } });
  await prisma.user.deleteMany({ where: { id: { in: [anna, bert] } } });
  await prisma.$disconnect();
});

const window = { from: FROM.toISOString(), to: TO.toISOString() };

describe("a person's usage is theirs alone", () => {
  it('counts each person by their own connection, and never names the other one', async () => {
    const annas = await privacy.usage(anna, window);
    const berts = await privacy.usage(bert, window);

    expect(annas.byConnection).toEqual([
      expect.objectContaining({ connectionId: annaConnection, label: 'Annas Schlüssel', runs: 2 }),
    ]);
    expect(annas.others).toEqual([expect.objectContaining({ scope: 'SYSTEM', runs: 1 })]);
    expect(berts.byConnection).toEqual([
      expect.objectContaining({ connectionId: bertConnection, label: 'Berts Schlüssel', runs: 1 }),
    ]);
    expect(berts.others).toEqual([expect.objectContaining({ scope: null, runs: 1 })]);

    const both = JSON.stringify([annas, berts]);
    expect(JSON.stringify(annas)).not.toContain(bertConnection);
    expect(JSON.stringify(berts)).not.toContain(annaConnection);
    expect(both).not.toContain(ANNA_SECRET);
    expect(both).not.toContain(BERT_SECRET);
  });

  it("shows an admin the people's own connections only as one line without a name", async () => {
    const report = await usage.usage(window);
    const personal = report.byConnection.filter((row) => row.scope === 'USER');
    expect(personal).toEqual([
      expect.objectContaining({ connectionId: null, label: null, provider: null, runs: 3 }),
    ]);
    const deployment = report.byConnection.find((row) => row.scope === 'SYSTEM');
    expect(deployment).toMatchObject({ connectionId: 'aic_system_openrouter', runs: 1 });
    expect(report.byConnection.find((row) => row.scope === null)).toMatchObject({ runs: 1 });
    expect(report.cost.ownKeyRuns).toBe(3);

    const text = JSON.stringify(report);
    for (const hidden of [annaConnection, bertConnection, 'Annas Schlüssel', 'Berts Schlüssel']) {
      expect(text).not.toContain(hidden);
    }
    expect(text).not.toContain(ANNA_SECRET);
  });
});

describe('the run inspector names a connection to its owner alone', () => {
  it('tells Bert that a person paid for Annas run, and Anna which connection', async () => {
    const row = {
      writeMode: null,
      autonomousPageIds: [],
      autonomousSubtreeIds: [],
      autonomousPagesCreated: 0,
      createdAt: FROM,
      startedAt: null,
      finishedAt: null,
      correlationId: null,
      traceId: null,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      reasoningTokens: null,
      providerCostMicroUsd: null,
      estimatedCostMicroUsd: null,
      durationMs: null,
      provider: 'openrouter',
      connectionId: annaConnection,
      billingScope: 'USER' as const,
      routingReason: 'policy',
    };
    const inspect = (connections: Map<string, { label: string; provider: string; own: boolean }>) =>
      buildRunInspection({
        run: {} as Parameters<typeof buildRunInspection>[0]['run'],
        row,
        events: [],
        relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
        titles: { documents: new Map(), savedQueries: new Map(), connections },
      }).billing;

    const forAnna = inspect(
      new Map([[annaConnection, { label: 'Annas Schlüssel', provider: 'openrouter', own: true }]]),
    );
    const forBert = inspect(
      new Map([[bertConnection, { label: 'Berts Schlüssel', provider: 'openrouter', own: true }]]),
    );
    expect(forAnna).toMatchObject({
      scope: 'USER',
      paidByReader: true,
      connectionId: annaConnection,
      label: 'Annas Schlüssel',
      routingReason: 'policy',
    });
    expect(forBert).toMatchObject({
      scope: 'USER',
      paidByReader: false,
      connectionId: null,
      label: null,
    });
  });
});

describe('which providers may see what', () => {
  it("keeps a person's list to that person and refuses it from a run", async () => {
    const set = await privacy.set(
      { userId: anna, sessionId: 'session-anna' },
      {
        allowedProviders: ['synthetic'],
      },
    );
    expect(set.allowedProviders).toEqual(['synthetic']);
    expect((await privacy.read(bert, undefined)).allowedProviders).toBeNull();

    const fromRun = await privacy
      .set({ userId: anna, sessionId: 'service:run-1' }, { allowedProviders: null })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(fromRun).toBeInstanceOf(AppError);
    expect((fromRun as AppError).code).toBe('ai_privacy_from_run');
    expect((await privacy.read(anna, undefined)).allowedProviders).toEqual(['synthetic']);

    await privacy.set({ userId: anna, sessionId: 'session-anna' }, { allowedProviders: null });
    expect((await privacy.read(anna, undefined)).allowedProviders).toBeNull();
  });

  it("reads a workspace's list for its members, and for nobody else", async () => {
    await prisma.workspaceSetting.create({
      data: { workspaceId: shared, key: PROVIDER_ALLOW_SETTINGS.cline, value: false },
    });
    const read = await privacy.read(bert, shared);
    expect(read.workspace).toEqual({
      workspaceId: shared,
      allowedProviders: ['openrouter', 'synthetic', 'elevenlabs'],
      deploymentKeyAllowed: true,
      workspaceKey: false,
    });
    // Bert is no member of Anna's own workspace: no answer about it.
    const foreign = await privacy.read(bert, annasOwn).then(
      () => null,
      (error: unknown) => error,
    );
    expect(foreign).toBeInstanceOf(AuthorizationError);
  });

  it('names the data processing of every provider, and a key in none of it', async () => {
    const read = await privacy.read(anna, undefined);
    expect(read.providers.map((entry) => entry.provider).toSorted()).toEqual([
      'cline',
      'elevenlabs',
      'openrouter',
      'synthetic',
    ]);
    expect(JSON.stringify(read)).not.toContain(ANNA_SECRET);
  });
});
