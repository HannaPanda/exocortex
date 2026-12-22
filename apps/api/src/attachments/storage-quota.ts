import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { type SettingsService } from '../platform/settings.service';

const GIB = 1_024 * 1_024 * 1_024;
const MIB = 1_024 * 1_024;

/** "9.8 GiB": a byte count for the English message an agent reads. */
function describe(bytes: number): string {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GiB` : `${(bytes / MIB).toFixed(1)} MiB`;
}

/**
 * The storage limit of a workspace (issue #272, step 1c).
 *
 * The limit is the setting `attachments.workspaceStorageLimitBytes` as the
 * workspace resolves it (ADR-023: its own value under the deployment's
 * ceiling, 0 for none). What is in use is counted exactly the way the admin
 * page counts it (`StorageUsageService`): every live file of the workspace and
 * its preview, wherever the page is. Every path that puts a new object into
 * the storage asks `assertStorageRoom` before it does, with the bytes it is
 * about to add, so a refusal comes before anything was stored.
 *
 * Plain functions over the client and the settings rather than a service of
 * its own, because the services that store files already hold both.
 *
 * Two uploads at the same moment may both fit alone and pass together; the
 * limit is a decision about cost, not a hard reservation, and the next upload
 * after them is refused.
 */

/** The workspace's limit in bytes, or null when it has none. */
export async function storageLimitOf(
  settings: SettingsService,
  workspaceId: string,
): Promise<number | null> {
  const resolved = await settings.forWorkspace(workspaceId);
  const limit = resolved.settings['attachments.workspaceStorageLimitBytes'];
  return limit === 0 ? null : limit;
}

/**
 * The rows whose objects still lie in the storage: every live file, and a
 * deleted one while it is in the trash (issue #413).
 */
export const OCCUPIES_STORAGE = { OR: [{ deletedAt: null }, { restorable: true }] };

/** Files plus previews the workspace occupies, the admin page's figure. */
export async function storageUsedBytes(prisma: PrismaClient, workspaceId: string): Promise<number> {
  const sum = await prisma.attachment.aggregate({
    where: { workspaceId, ...OCCUPIES_STORAGE },
    _sum: { byteSize: true, previewByteSize: true },
  });
  return (sum._sum.byteSize ?? 0) + (sum._sum.previewByteSize ?? 0);
}

/** Throws `storage_limit_reached` when `bytes` more would not fit. */
export async function assertStorageRoom(
  prisma: PrismaClient,
  settings: SettingsService,
  workspaceId: string,
  bytes: number,
): Promise<void> {
  const limitBytes = await storageLimitOf(settings, workspaceId);
  if (limitBytes === null) return;
  const usedBytes = await storageUsedBytes(prisma, workspaceId);
  if (usedBytes + bytes <= limitBytes) return;
  throw new AppError(
    'storage_limit_reached',
    `This workspace's storage is full: ${describe(usedBytes)} of its ${describe(limitBytes)} ` +
      `limit are in use, and this needs ${describe(bytes)} more. Delete files it no longer ` +
      'needs for good (files in the trash still count) or ask an administrator to raise ' +
      'the limit.',
    { limitBytes, usedBytes, requestedBytes: bytes },
  );
}
