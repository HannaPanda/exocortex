import { TRANSCRIPTION_AUDIO_GRACE_MS, TRANSCRIPTION_RECORD_DAYS } from '@exocortex/contracts';

import { DAY_MS, type MaintenanceContext } from './context';

/**
 * Voice messages leave nothing behind (issue #211, ADR-136).
 *
 * The worker deletes a voice message's audio right after the call, whatever
 * it answered. This is the net under that, run every minute with the reaper
 * of stale runs: an object whose row is older than
 * `TRANSCRIPTION_AUDIO_GRACE_MS` (a request that went away, a worker that
 * stopped, a deletion that failed) is deleted, and a row still waiting is
 * settled as `abandoned`. Receipts older than `TRANSCRIPTION_RECORD_DAYS` go
 * too; they hold ids, a length and an outcome, never audio or text.
 */
export async function sweepTranscriptions(
  context: Pick<MaintenanceContext, 'prisma' | 'storage' | 'logger'>,
  now = Date.now(),
): Promise<{ audioDeleted: number; abandoned: number; pruned: number }> {
  const { prisma, storage, logger } = context;
  const before = new Date(now - TRANSCRIPTION_AUDIO_GRACE_MS);
  const stale = await prisma.transcription.findMany({
    where: {
      createdAt: { lt: before },
      OR: [{ storageKey: { not: null } }, { status: 'PENDING' }],
    },
    select: { id: true, storageKey: true, status: true },
    take: 200,
  });
  let audioDeleted = 0;
  let abandoned = 0;
  for (const row of stale) {
    if (row.storageKey !== null) {
      try {
        await storage.deleteObject({ key: row.storageKey });
      } catch (error: unknown) {
        logger.error('Could not delete the audio of a voice message', error, {
          transcriptionId: row.id,
        });
        continue;
      }
      audioDeleted += 1;
    }
    const settled = await prisma.transcription.updateMany({
      where: { id: row.id },
      data: {
        storageKey: null,
        ...(row.status === 'PENDING'
          ? { status: 'FAILED', errorCode: 'abandoned', finishedAt: new Date(now) }
          : {}),
      },
    });
    if (row.status === 'PENDING') abandoned += settled.count;
  }
  const { count: pruned } = await prisma.transcription.deleteMany({
    where: {
      createdAt: { lt: new Date(now - TRANSCRIPTION_RECORD_DAYS * DAY_MS) },
      storageKey: null,
    },
  });
  if (audioDeleted + abandoned + pruned > 0) {
    logger.info('Voice messages swept', { audioDeleted, abandoned, pruned });
  }
  return { audioDeleted, abandoned, pruned };
}
