import { ACCOUNT_DELETION_MAX_ATTEMPTS, QUEUE_NAMES } from '@exocortex/contracts';

import { type MaintenanceTask } from './context';

/** Deletions queued per run; the next run takes the rest. */
const BATCH = 50;

/**
 * Queues every account deletion that may run now (issue #150, ADR-131):
 * one whose grace period is over, one whose worker stopped holding it (the
 * lease ran out) and one that failed and whose retry wait has passed, as long
 * as it has attempts left. A blocked deletion waits for an admin.
 *
 * The job claims its row with one conditional update, so a deletion queued
 * by this sweep and by an admin's "immediately" at once still runs once.
 */
export const runAccountDeletions: MaintenanceTask = async ({ prisma, queues, logger, payload }) => {
  const now = new Date();
  const due = await prisma.accountDeletion.findMany({
    where: {
      status: { in: ['SCHEDULED', 'RUNNING', 'FAILED'] },
      scheduledFor: { lte: now },
      attempts: { lt: ACCOUNT_DELETION_MAX_ATTEMPTS },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    select: { id: true },
    orderBy: { scheduledFor: 'asc' },
    take: BATCH,
  });
  for (const row of due) {
    await queues.enqueue(QUEUE_NAMES.accountDeletion, {
      correlationId: payload.correlationId,
      deletionId: row.id,
    });
  }
  if (due.length > 0) logger.info('Account deletions queued', { count: due.length });
};
