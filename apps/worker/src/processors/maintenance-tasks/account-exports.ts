import { ACCOUNT_EXPORT_RECEIPT_DAYS, ACCOUNT_EXPORT_STALE_MINUTES } from '@exocortex/contracts';

import { DAY_MS, type MaintenanceTask } from './context';

/** Archives deleted per run; the next hour takes the rest. */
const BATCH = 200;

/**
 * The life of a personal data export after it is written (issue #150,
 * ADR-128), in three steps that each stand on their own:
 *
 *   1. an archive past its `expiresAt` is deleted from the storage, then its
 *      row is marked `EXPIRED` and forgets the key. The object goes first:
 *      a row that says expired while its archive still exists would be a
 *      copy nobody is responsible for any more;
 *   2. an export still pending or running long after it was asked for has
 *      lost its worker and is closed as `FAILED` with `worker_lost`;
 *   3. a finished row older than `ACCOUNT_EXPORT_RECEIPT_DAYS` is deleted,
 *      unless it still holds an archive (which step 1 removes first).
 *
 * Hourly, so an archive outlives its expiry by an hour at most; the API
 * answers an expired one as expired in that hour already.
 */
export const pruneAccountExports: MaintenanceTask = async ({ prisma, storage, logger }) => {
  const now = new Date();

  const expired = await prisma.accountExport.findMany({
    where: { status: 'READY', expiresAt: { lte: now } },
    select: { id: true, storageKey: true },
    take: BATCH,
  });
  let deleted = 0;
  for (const row of expired) {
    if (row.storageKey !== null) {
      // Deleting a key that is already gone succeeds; a storage that cannot
      // be reached throws, and the row stays for the next hour.
      await storage.deleteObject({ key: row.storageKey });
    }
    await prisma.accountExport.update({
      where: { id: row.id },
      data: { status: 'EXPIRED', storageKey: null },
    });
    deleted += 1;
  }

  const stale = await prisma.accountExport.updateMany({
    where: {
      status: { in: ['PENDING', 'RUNNING'] },
      requestedAt: { lt: new Date(now.getTime() - ACCOUNT_EXPORT_STALE_MINUTES * 60_000) },
    },
    data: { status: 'FAILED', finishedAt: now, errorCode: 'worker_lost' },
  });

  const receipts = await prisma.accountExport.deleteMany({
    where: {
      status: { in: ['EXPIRED', 'FAILED'] },
      storageKey: null,
      requestedAt: { lt: new Date(now.getTime() - ACCOUNT_EXPORT_RECEIPT_DAYS * DAY_MS) },
    },
  });

  if (deleted > 0 || stale.count > 0 || receipts.count > 0) {
    logger.info('Account exports pruned', {
      archivesDeleted: deleted,
      closedAsLost: stale.count,
      receiptsDeleted: receipts.count,
    });
  }
};
