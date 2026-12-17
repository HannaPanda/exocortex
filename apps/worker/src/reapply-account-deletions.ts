/**
 * Deletes again every account a restored database brought back (issue #150
 * stage 3, ADR-132).
 *
 *   pnpm account-deletions:reapply <deletion-register.tsv>            delete them
 *   pnpm account-deletions:reapply <deletion-register.tsv> --dry-run  count only
 *
 * Run after a database restore and before the units start again: take the
 * register from the newest snapshot, not from the one restored
 * (`deploy/README.md`, "Restoring"). It writes the register's entries back
 * into the database and runs the ordinary account-deletion job for every
 * account whose hash it names, one after the other, in this process. It needs
 * the database, the object storage and Redis of the deployment, never the API.
 *
 * Idempotent: a second run matches nothing. The report holds counts only.
 */
import { readFileSync } from 'node:fs';

import { loadWorkerEnv } from '@exocortex/config';
import { type QUEUE_NAMES } from '@exocortex/contracts';
import { createPrismaClient } from '@exocortex/database';
import { createCorrelationId, createLogger } from '@exocortex/logger';
import { type JobHandler, QueueRegistry } from '@exocortex/queue';

import { createQueuePurge } from './account-deletion/queue-purge';
import {
  matchRegisteredAccounts,
  parseDeletionRegister,
  reapplyAccountDeletions,
} from './account-deletion/reapply';
import { createAccountDeletionProcessor } from './processors/account-deletion';
import { createStorage } from './runtime';

async function main(argv: readonly string[]): Promise<void> {
  const args = argv.filter((arg) => arg !== '--');
  const dryRun = args.includes('--dry-run');
  const file = args.find((arg) => !arg.startsWith('--'));
  if (file === undefined) {
    throw new Error('Usage: pnpm account-deletions:reapply <deletion-register.tsv> [--dry-run]');
  }

  const env = loadWorkerEnv();
  const logger = createLogger({ name: 'account-deletions-reapply', level: env.LOG_LEVEL });
  const entries = parseDeletionRegister(readFileSync(file, 'utf8'));
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  try {
    if (dryRun) {
      const matched = await matchRegisteredAccounts(prisma, entries);
      process.stdout.write(
        `${JSON.stringify({ dryRun: true, entries: entries.length, matched: matched.length })}\n`,
      );
      return;
    }
    const queues = new QueueRegistry({ redisUrl: env.REDIS_URL, logger });
    try {
      const handler: JobHandler<typeof QUEUE_NAMES.accountDeletion> =
        createAccountDeletionProcessor({
          prisma,
          storage: createStorage(env, logger),
          purgeQueues: createQueuePurge(queues),
        });
      const correlationId = createCorrelationId();
      const result = await reapplyAccountDeletions({
        prisma,
        entries,
        correlationId,
        runDeletion: async (deletionId) => {
          await handler({
            payload: { correlationId, deletionId },
            logger,
            reportProgress: async () => {},
          } as unknown as Parameters<typeof handler>[0]);
        },
      });
      logger.info('Account deletions re-applied after a restore', { ...result });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.blocked > 0 || result.failed > 0) process.exitCode = 2;
    } finally {
      await queues.close();
    }
  } finally {
    await prisma.$disconnect();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
