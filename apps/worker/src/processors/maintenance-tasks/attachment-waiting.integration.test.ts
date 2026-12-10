import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { retryWaitingAttachments } from './attachment-waiting';
import { type MaintenanceContext } from './context';

/**
 * A PDF waiting for its text engine is tried again, and the admins hear about
 * the outage once (issue #384, ADR-110). No PDF is involved: the rows are what
 * the extraction job would have written, and nothing here reads a file.
 */
loadDotEnv();

let prisma: PrismaClient;
let adminId: string;
let workspaceId: string;
let attachmentId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const admin = await prisma.user.create({
    data: { email: `outage-${suffix}@exocortex.test`, name: 'Admin', role: 'ADMIN' },
  });
  adminId = admin.id;
  await prisma.pushSubscription.create({
    data: {
      userId: adminId,
      endpoint: `https://push.example.org/${suffix}`,
      p256dh: 'key',
      auth: 'auth',
      label: 'Telefon',
      kinds: ['EXTRACTION'],
    },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: `Warten ${suffix}`,
      slug: `warten-${suffix}`,
      members: { create: [{ userId: adminId, role: 'OWNER' }] },
    },
  });
  workspaceId = workspace.id;
  const attachment = await prisma.attachment.create({
    data: {
      workspaceId,
      filename: 'selbst-erzeugt.pdf',
      mimeType: 'application/pdf',
      byteSize: 10,
      storageKey: `test/${suffix}.pdf`,
      createdById: adminId,
      textStatus: 'PENDING',
      textWaitingSince: new Date(Date.now() - 10 * 60 * 1000),
      textRetryAt: new Date(Date.now() - 1000),
    },
  });
  attachmentId = attachment.id;
});

afterAll(async () => {
  await prisma.extractionOutage.deleteMany({});
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  await prisma.$disconnect();
});

function run(
  enqueue: ReturnType<typeof vi.fn>,
  adminNotifier: MaintenanceContext['adminNotifier'],
) {
  return retryWaitingAttachments({
    prisma,
    queues: { enqueue } as unknown as QueueRegistry,
    appUrl: 'https://exocortex.test',
    adminNotifier,
    payload: { task: 'retry-waiting-attachments', correlationId: 'c1', workspaceId: null },
    logger: { info: () => undefined, warn: () => undefined },
  } as unknown as MaintenanceContext);
}

describe('retry-waiting-attachments (issue #384)', () => {
  it('hands a due file back once and tells the admins about the outage once', async () => {
    const enqueue = vi.fn(async () => undefined);
    const sent: string[] = [];
    const notifier = { send: async (body: string) => void sent.push(body) };

    await run(enqueue, notifier);

    const calls = enqueue.mock.calls as unknown as [string, Record<string, unknown>][];
    const extraction = calls.filter(([queue]) => queue === 'attachment-text');
    expect(extraction).toHaveLength(1);
    expect(extraction[0]?.[1]).toMatchObject({ attachmentId, reason: 'retry' });
    const pushes = calls.filter(([queue, job]) => queue === 'push' && job.userId === adminId);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.[1]).toMatchObject({ kind: 'EXTRACTION' });
    expect(JSON.stringify(pushes[0]?.[1])).not.toContain('selbst-erzeugt');
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('selbst-erzeugt');

    // The lease keeps the file from being queued again, and the outage is
    // not announced a second time.
    const again = vi.fn(async () => undefined);
    await run(again, notifier);
    expect(again).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it('gives the all-clear once the file was read', async () => {
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: {
        textStatus: 'READY',
        textExtractedAt: new Date(),
        textWaitingSince: null,
        textRetryAt: null,
      },
    });
    const enqueue = vi.fn(async () => undefined);
    const sent: string[] = [];
    await run(enqueue, { send: async (body: string) => void sent.push(body) });

    expect(sent).toHaveLength(1);
    expect(await prisma.extractionOutage.count({ where: { endedAt: null } })).toBe(0);
  });
});
