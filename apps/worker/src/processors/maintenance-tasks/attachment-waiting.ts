import { QUEUE_NAMES } from '@exocortex/contracts';
import { attachmentTextJobOptions } from '@exocortex/database';

import { type MaintenanceTask } from './context';
import { watchExtractionOutage } from './extraction-outage';

/** How many waiting files one run hands back to the extraction queue. */
const RETRY_BATCH = 20;
/**
 * How long a handed-back file is left alone before the sweep takes it again.
 * The job writes the next attempt itself when the engine fails once more, and
 * clears it when the file is read; this only catches a job that was lost.
 */
const RETRY_LEASE_MS = 30 * 60 * 1000;

/**
 * Tries the PDFs again whose text engine failed, once their gap is over
 * (issue #384).
 *
 * A file is claimed by moving its `textRetryAt` a lease ahead, filtered on
 * the value this run read, so two overlapping runs never queue it twice and a
 * Docling conversion that takes minutes is not queued again every minute.
 * Then it tells the admins what changed about the outage, if anything.
 */
export const retryWaitingAttachments: MaintenanceTask = async (context) => {
  const { prisma, queues, payload, logger } = context;
  const now = new Date();
  const due = await prisma.attachment.findMany({
    where: { deletedAt: null, textStatus: 'PENDING', textRetryAt: { lte: now } },
    orderBy: { textRetryAt: 'asc' },
    take: RETRY_BATCH,
    select: { id: true, workspaceId: true, textRetryAt: true },
  });
  let queued = 0;
  for (const row of due) {
    const claimed = await prisma.attachment.updateMany({
      where: { id: row.id, textRetryAt: row.textRetryAt },
      data: { textRetryAt: new Date(now.getTime() + RETRY_LEASE_MS) },
    });
    if (claimed.count === 0) continue;
    await queues.enqueue(
      QUEUE_NAMES.attachmentText,
      {
        correlationId: payload.correlationId,
        attachmentId: row.id,
        workspaceId: row.workspaceId,
        reason: 'retry',
      },
      await attachmentTextJobOptions(prisma, row.id, 'retry'),
    );
    queued += 1;
  }
  if (queued > 0) logger.info('Waiting attachments handed back for extraction', { queued });
  await watchExtractionOutage(context);
};
