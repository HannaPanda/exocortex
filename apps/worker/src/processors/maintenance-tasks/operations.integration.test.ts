import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createOpsRecorder, createPrismaClient, type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { type MaintenanceContext } from './context';
import { notifyOperations, sendOperationsDigest } from './operations';

/**
 * The admins hear what only the application knows (issue #385, ADR-111).
 * No model is called: the recorder is fed what a provider would have told it,
 * and the sweeps are run against those rows.
 */
loadDotEnv();

let prisma: PrismaClient;
let adminId: string;
let modelSlug: string;
const notCoveredSlug = `test/not-covered-${Date.now().toString(36)}`;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const admin = await prisma.user.create({
    data: { email: `ops-${suffix}@exocortex.test`, name: 'Admin', role: 'ADMIN' },
  });
  adminId = admin.id;
  await prisma.pushSubscription.create({
    data: {
      userId: adminId,
      endpoint: `https://push.example.org/${suffix}`,
      p256dh: 'key',
      auth: 'auth',
      label: 'Telefon',
      kinds: ['MODEL_NOT_COVERED', 'MODEL_UNAVAILABLE', 'SUBSCRIPTION_FALLBACK'],
    },
  });
  modelSlug = `test/unreachable-${suffix}`;
  await prisma.aiModel.create({
    data: {
      slug: modelSlug,
      displayName: 'Unerreichbar',
      contextWindowTokens: 1000,
      inputMicroUsdPerMTok: 1,
      outputMicroUsdPerMTok: 1,
    },
  });
  await prisma.opsEvent.deleteMany({});
  await prisma.opsNotice.deleteMany({});
});

afterAll(async () => {
  await prisma.opsEvent.deleteMany({});
  await prisma.opsNotice.deleteMany({});
  await prisma.aiModel.deleteMany({ where: { slug: modelSlug } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  await prisma.$disconnect();
});

function context(enqueue: ReturnType<typeof vi.fn>): MaintenanceContext {
  return {
    prisma,
    queues: { enqueue } as unknown as QueueRegistry,
    appUrl: 'https://exocortex.test',
    payload: { task: 'notify-operations', correlationId: 'c1', workspaceId: null },
    logger: { info: () => undefined, warn: () => undefined },
  } as unknown as MaintenanceContext;
}

/** Lets the recorder's fire-and-forget writes land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('operational notices (issue #385)', () => {
  it('tells the admins once about a model the plan lacks and a model nobody serves', async () => {
    const ops = createOpsRecorder(prisma, (what, error) => {
      throw new Error(`${what}: ${String(error)}`);
    });
    ops.modelNotCovered({ provider: 'cline', model: notCoveredSlug });
    ops.modelNotCovered({ provider: 'cline', model: notCoveredSlug });
    ops.modelUnavailable({ provider: 'openrouter', model: modelSlug });
    await settle();

    const enqueue = vi.fn(async () => undefined);
    await notifyOperations(context(enqueue));

    const calls = enqueue.mock.calls as unknown as [string, Record<string, unknown>][];
    const pushes = calls.filter(([queue, job]) => queue === 'push' && job.userId === adminId);
    expect(pushes.map(([, job]) => String(job.kind)).sort((a, b) => a.localeCompare(b))).toEqual([
      'MODEL_NOT_COVERED',
      'MODEL_UNAVAILABLE',
    ]);
    expect(JSON.stringify(pushes)).toContain(notCoveredSlug);
    expect(JSON.stringify(pushes)).toContain(modelSlug);
    const marked = await prisma.aiModel.findUniqueOrThrow({ where: { slug: modelSlug } });
    expect(marked.unavailableSince).not.toBeNull();

    // Nothing new: nobody is told twice.
    const again = vi.fn(async () => undefined);
    await notifyOperations(context(again));
    expect(again).not.toHaveBeenCalled();

    // The next answer clears the mark.
    ops.modelAnswered({ provider: 'openrouter', model: modelSlug });
    await settle();
    const cleared = await prisma.aiModel.findUniqueOrThrow({ where: { slug: modelSlug } });
    expect(cleared.unavailableSince).toBeNull();
    expect(cleared.unavailableNotifiedAt).toBeNull();
  });

  it('sums the fallbacks of the day into one evening summary', async () => {
    const ops = createOpsRecorder(prisma, (what, error) => {
      throw new Error(`${what}: ${String(error)}`);
    });
    for (const cost of [100_000, 250_000, null]) {
      ops.fellBack({
        from: 'cline',
        to: 'openrouter',
        model: 'cline-pass/x',
        fallbackModel: 'x',
        status: cost === null ? null : 429,
        costMicroUsd: cost,
      });
    }
    await settle();

    const stored = await prisma.opsEvent.findMany({
      where: { kind: 'SUBSCRIPTION_FALLBACK', model: 'cline-pass/x' },
    });
    expect(
      stored.map((event) => event.refusalStatus).toSorted((a, b) => (a ?? -1) - (b ?? -1)),
    ).toEqual([0, 429, 429]);

    const enqueue = vi.fn(async () => undefined);
    await sendOperationsDigest(context(enqueue));

    const notice = await prisma.opsNotice.findFirstOrThrow({
      where: { message: 'ops.fallbackDigest' },
    });
    expect(notice).toMatchObject({
      kind: 'SUBSCRIPTION_FALLBACK',
      count: 3,
      costMicroUsd: 350_000,
    });
    const calls = enqueue.mock.calls as unknown as [string, Record<string, unknown>][];
    const pushes = calls.filter(([queue, job]) => queue === 'push' && job.userId === adminId);
    expect(pushes.map(([, job]) => job.kind)).toEqual(['SUBSCRIPTION_FALLBACK']);

    // The next summary counts from this one: a quiet evening sends nothing.
    const quiet = vi.fn(async () => undefined);
    await sendOperationsDigest(context(quiet));
    expect(quiet).not.toHaveBeenCalled();
  });
});
