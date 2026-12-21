import { type PrismaClient } from '@exocortex/database';

/**
 * One carrying on at a time per run or work item (issue #441).
 *
 * An answer is carried on by whoever notices first that nothing is left to
 * wait for: the request that answered, the end of an approved call on the bus,
 * or the sweep. Each reads what was not posted yet and posts it; two of them
 * at once would post it twice. The advisory lock is held by a transaction of
 * its own while the work runs beside it, so the second reads after the first
 * has marked what it posted, and finds nothing.
 */
export async function withCarryOnLock<TResult>(
  prisma: PrismaClient,
  key: string,
  work: () => Promise<TResult>,
): Promise<TResult> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`carry-on:${key}`}))`;
      return work();
    },
    { maxWait: 30_000, timeout: 120_000 },
  );
}
