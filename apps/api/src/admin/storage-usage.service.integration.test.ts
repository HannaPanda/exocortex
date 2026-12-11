import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { assertStorageRoom } from '../attachments/storage-quota';
import { OutboxService } from '../common/outbox.service';
import { SettingsService } from '../platform/settings.service';

import { StorageUsageService } from './storage-usage.service';

/**
 * The storage each workspace occupies (issue #272, step 1b).
 *
 * What the figures mean is decided by which rows count: a deleted file is gone
 * from the bucket and must not count, a file on a trashed page is still there
 * and must, and a preview is an object of its own that is counted beside its
 * file rather than inside it.
 */
loadDotEnv();

let prisma: PrismaClient;
let service: StorageUsageService;
let settings: SettingsService;
const GIB = 1_024 * 1_024 * 1_024;
let userId: string;
let fullId: string;
let emptyId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const logger = createLogger({ name: 'api-test', level: 'silent' });
  settings = new SettingsService(prisma, logger, new OutboxService(prisma, logger));
  service = new StorageUsageService(prisma, settings);

  const suffix = Date.now().toString(36);
  const user = await prisma.user.create({
    data: { email: `storage-${suffix}@exocortex.test`, name: 'Speicher', emailVerified: true },
  });
  userId = user.id;
  const full = await prisma.workspace.create({
    data: {
      name: `Storage full ${suffix}`,
      slug: `storage-full-${suffix}`,
      members: { create: [{ userId, role: 'OWNER' }] },
    },
  });
  fullId = full.id;
  const empty = await prisma.workspace.create({
    data: { name: `Storage empty ${suffix}`, slug: `storage-empty-${suffix}`, isMemory: true },
  });
  emptyId = empty.id;

  const trashed = await prisma.document.create({
    data: {
      workspaceId: fullId,
      title: 'Im Papierkorb',
      type: 'PAGE',
      orderKey: 'a0',
      createdById: userId,
      updatedById: userId,
      archivedAt: new Date(),
    },
  });

  const base = { workspaceId: fullId, createdById: userId, mimeType: 'image/png' };
  await prisma.attachment.createMany({
    data: [
      {
        ...base,
        filename: 'a.png',
        byteSize: 3_000_000_000,
        storageKey: `test/${suffix}/a`,
        previewKey: `test/${suffix}/a-preview`,
        previewMimeType: 'image/webp',
        previewByteSize: 40_000,
      },
      // Still stored: the page is only in the trash.
      {
        ...base,
        documentId: trashed.id,
        filename: 'b.png',
        byteSize: 2_000,
        storageKey: `test/${suffix}/b`,
      },
      // Gone from the bucket: never counted.
      {
        ...base,
        filename: 'c.png',
        byteSize: 9_999_999,
        storageKey: `test/${suffix}/c`,
        deletedAt: new Date(),
      },
    ],
  });
});

afterAll(async () => {
  await prisma.setting.deleteMany({ where: { key: 'attachments.workspaceStorageLimitBytes' } });
  await prisma.workspace.deleteMany({ where: { id: { in: [fullId, emptyId] } } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('StorageUsageService', () => {
  it('counts live files and their previews apart, per workspace', async () => {
    const usage = await service.usage();
    const full = usage.workspaces.find((row) => row.workspaceId === fullId);
    expect(full).toMatchObject({
      isMemory: false,
      archived: false,
      owners: [{ userId, name: 'Speicher' }],
      files: { count: 2, bytes: 3_000_002_000 },
      previews: { count: 1, bytes: 40_000 },
      totalBytes: 3_000_042_000,
    });
  });

  it('lists a workspace without files with zeros, and sorts largest first', async () => {
    const usage = await service.usage();
    const empty = usage.workspaces.find((row) => row.workspaceId === emptyId);
    expect(empty).toMatchObject({
      isMemory: true,
      owners: [],
      files: { count: 0, bytes: 0 },
      previews: { count: 0, bytes: 0 },
      totalBytes: 0,
    });
    const totals = usage.workspaces.map((row) => row.totalBytes);
    expect(totals).toEqual(totals.toSorted((a, b) => b - a));
    expect(usage.total.totalBytes).toBe(
      usage.workspaces.reduce((sum, row) => sum + row.totalBytes, 0),
    );
  });

  it('sets limits, holds a workspace under the deployment, and refuses past them', async () => {
    // No limit anywhere is the default.
    const before = await service.usage();
    expect(before.deploymentLimitBytes).toBeNull();
    await assertStorageRoom(prisma, settings, fullId, 10 * GIB);

    const own = await service.setLimit({ workspaceId: fullId, limitBytes: 3 * GIB }, userId);
    expect(own.workspaces.find((row) => row.workspaceId === fullId)).toMatchObject({
      limitBytes: 3 * GIB,
      ownLimit: true,
    });
    expect(own.workspaces.find((row) => row.workspaceId === emptyId)).toMatchObject({
      limitBytes: null,
      ownLimit: false,
    });
    // 3 000 042 000 bytes in use, 3 221 225 472 allowed.
    await assertStorageRoom(prisma, settings, fullId, 200_000_000);
    await expect(assertStorageRoom(prisma, settings, fullId, 300_000_000)).rejects.toMatchObject({
      code: 'storage_limit_reached',
      details: { limitBytes: 3 * GIB, usedBytes: 3_000_042_000, requestedBytes: 300_000_000 },
    });

    // The deployment's limit is a ceiling the workspace's own stays under.
    const ceiling = await service.setLimit({ limitBytes: 2 * GIB }, userId);
    expect(ceiling.deploymentLimitBytes).toBe(2 * GIB);
    expect(ceiling.workspaces.find((row) => row.workspaceId === fullId)?.limitBytes).toBe(2 * GIB);
    expect(ceiling.workspaces.find((row) => row.workspaceId === emptyId)?.limitBytes).toBe(2 * GIB);
    await expect(
      service.setLimit({ workspaceId: fullId, limitBytes: 4 * GIB }, userId),
    ).rejects.toMatchObject({ code: 'setting_above_deployment_ceiling' });

    // Back to none: the workspace's own reset, the deployment's removed.
    await service.setLimit({ workspaceId: fullId, limitBytes: null }, userId);
    const after = await service.setLimit({ limitBytes: null }, userId);
    expect(after.deploymentLimitBytes).toBeNull();
    expect(after.workspaces.find((row) => row.workspaceId === fullId)).toMatchObject({
      limitBytes: null,
      ownLimit: false,
    });
  });
});
