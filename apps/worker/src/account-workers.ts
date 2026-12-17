import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { createQueuePurge } from './account-deletion/queue-purge';
import { createAccountDeletionProcessor } from './processors/account-deletion';
import { createAccountExportProcessor } from './processors/account-export';
import { type QueueWorker } from './queue-workers';
import { type WorkerRuntime } from './runtime';

/**
 * The two jobs about a person's whole account (issue #150), each one at a
 * time: a personal data export (ADR-128) holds its archive in memory until it
 * is stored, and an account deletion (ADR-131) can cascade through a large
 * workspace, which is better not run beside another one.
 */
export function startAccountWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  const { prisma, storage, apiClientFor, queues } = runtime;
  return [
    createTypedWorker({
      name: QUEUE_NAMES.accountExport,
      redisUrl: env.REDIS_URL,
      logger,
      concurrency: 1,
      handler: createAccountExportProcessor({ prisma, storage, apiClientFor }),
    }),
    createTypedWorker({
      name: QUEUE_NAMES.accountDeletion,
      redisUrl: env.REDIS_URL,
      logger,
      concurrency: 1,
      handler: createAccountDeletionProcessor({
        prisma,
        storage,
        purgeQueues: createQueuePurge(queues),
      }),
    }),
  ];
}
