import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import {
  accountDeletionRegisterHash,
  createPrismaClient,
  generateOrderKey,
  type PrismaClient,
} from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type ObjectStorage } from '@exocortex/storage';

import { createAccountDeletionProcessor } from '../processors/account-deletion';

import { parseDeletionRegister, reapplyAccountDeletions } from './reapply';

/**
 * Deleting again after a restore (issue #150 stage 3, ADR-132). An account
 * is deleted, the register is read out the way the backup reads it, and the
 * database is put back to how an older snapshot had it: the account with its
 * own workspace, no register entry, no receipt. Re-applying the register
 * deletes the account again, writes the entry back, and a second run changes
 * nothing. A third person, never deleted, is untouched.
 */
const logger: Logger = createLogger({ name: 'reapply-test', level: 'silent' });

let prisma: PrismaClient;
const stored = new Map<string, Buffer>();
const storage = {
  deleteObject: async (input: { key: string }) => {
    stored.delete(input.key);
  },
} as unknown as ObjectStorage;

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const handler = () =>
  createAccountDeletionProcessor({ prisma, storage, purgeQueues: async () => 0 });

async function runDeletion(deletionId: string): Promise<void> {
  const run = handler();
  await run({
    payload: { correlationId: 'reapply-test', deletionId },
    logger,
    reportProgress: async () => {},
  } as unknown as Parameters<typeof run>[0]);
}

/** The account as an older snapshot had it: alone in a workspace with a page and a file. */
async function account(id: string, label: string): Promise<{ workspaceId: string; key: string }> {
  await prisma.user.create({
    data: { id, email: `${label}-${suffix}@exocortex.test`, name: label, emailVerified: true },
  });
  const slug = `${label}-${suffix}`;
  const workspace = await prisma.workspace.create({
    data: { name: slug, slug, members: { create: { userId: id, role: 'OWNER' } } },
  });
  const page = await prisma.document.create({
    data: {
      workspaceId: workspace.id,
      type: 'PAGE',
      title: 'Eigene Seite',
      orderKey: generateOrderKey(null, null),
      createdById: id,
      updatedById: id,
    },
  });
  const key = `reapply-test/${label}-${suffix}`;
  stored.set(key, Buffer.from('bytes'));
  await prisma.attachment.create({
    data: {
      workspaceId: workspace.id,
      documentId: page.id,
      filename: 'datei.pdf',
      mimeType: 'application/pdf',
      byteSize: 5,
      storageKey: key,
      createdById: id,
    },
  });
  return { workspaceId: workspace.id, key };
}

/** The register as `deploy/backup-to-mega.sh` writes it: hash TAB time, one per line. */
async function registerFile(): Promise<string> {
  const rows = await prisma.accountDeletionRegister.findMany({ orderBy: { accountHash: 'asc' } });
  return rows.map((row) => `${row.accountHash}\t${row.deletedAt.toISOString()}`).join('\n');
}

const personId = `reapply-person-${suffix}`;
const bystanderId = `reapply-bystander-${suffix}`;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: loadWorkerEnv().DATABASE_URL });
  await account(bystanderId, 'bystander');
});

afterAll(async () => {
  const hashes = [personId, bystanderId].map(accountDeletionRegisterHash);
  await prisma.accountDeletionRegister.deleteMany({ where: { accountHash: { in: hashes } } });
  await prisma.accountDeletion.deleteMany({ where: { userId: { in: [personId, bystanderId] } } });
  await prisma.workspace.deleteMany({ where: { slug: { endsWith: suffix } } });
  await prisma.user.deleteMany({ where: { id: { in: [personId, bystanderId] } } });
  await prisma.$disconnect();
});

describe('re-applying deletions after a restore (issue #150 stage 3)', () => {
  let register: string;

  it('writes the hash, never the id, into the register when the job deletes an account', async () => {
    await account(personId, 'person');
    const deletion = await prisma.accountDeletion.create({
      data: {
        userId: personId,
        origin: 'SELF',
        requestedById: personId,
        scheduledFor: new Date(Date.now() - 1000),
        correlationId: 'reapply-test',
      },
    });
    await runDeletion(deletion.id);

    expect(await prisma.user.count({ where: { id: personId } })).toBe(0);
    register = await registerFile();
    expect(register).toContain(accountDeletionRegisterHash(personId));
    expect(register).not.toContain(personId);
  });

  it('deletes the account again once a restore brought it back', async () => {
    // What restoring a snapshot from before the deletion leaves behind.
    const restored = await account(personId, 'person');
    await prisma.accountDeletion.deleteMany({ where: { userId: personId } });
    await prisma.accountDeletionRegister.deleteMany({
      where: { accountHash: accountDeletionRegisterHash(personId) },
    });

    const result = await reapplyAccountDeletions({
      prisma,
      entries: parseDeletionRegister(register),
      runDeletion,
      correlationId: 'reapply-test',
    });

    expect(result).toMatchObject({ matched: 1, deleted: 1, blocked: 0, failed: 0 });
    expect(result.registerRestored).toBeGreaterThanOrEqual(1);
    expect(await prisma.user.count({ where: { id: personId } })).toBe(0);
    expect(await prisma.workspace.count({ where: { id: restored.workspaceId } })).toBe(0);
    expect(stored.has(restored.key)).toBe(false);
    expect(
      await prisma.accountDeletionRegister.count({
        where: { accountHash: accountDeletionRegisterHash(personId) },
      }),
    ).toBe(1);
    const receipt = await prisma.accountDeletion.findFirstOrThrow({ where: { userId: personId } });
    expect(receipt.status).toBe('DONE');
    expect(receipt.counts).toMatchObject({ reappliedAfterRestore: 1, accountDeleted: 1 });
  });

  it('changes nothing on a second run, and never touches an account it does not name', async () => {
    const result = await reapplyAccountDeletions({
      prisma,
      entries: parseDeletionRegister(register),
      runDeletion,
      correlationId: 'reapply-test',
    });

    expect(result).toMatchObject({ matched: 0, deleted: 0, registerRestored: 0 });
    expect(await prisma.user.count({ where: { id: bystanderId } })).toBe(1);
    expect(await prisma.accountDeletion.count({ where: { userId: bystanderId } })).toBe(0);
  });
});
