import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { createExternalToolLoader } from './external-mcp-tools';
import { createApprovedCallProcessor } from './processors/approved-call';
import { type QueueWorker } from './queue-workers';
import { type WorkerRuntime } from './runtime';

/**
 * Approved calls (issue #427, ADR-141): one call a person approved after the
 * foreign-text lock refused it, run once, answered to the browser's request
 * if it still waits, and announced when it ends (issue #441). Concurrency 2,
 * like a picture: a person waits behind every job, and one slow external
 * server should not hold the next decision up.
 */
export function startApprovedCallWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker {
  const { prisma, readSettings, toolRunnerFactory, bus, queues } = runtime;
  return createTypedWorker({
    name: QUEUE_NAMES.approvedCall,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createApprovedCallProcessor({
      prisma,
      settings: readSettings,
      toolRunnerFactory,
      externalTools: createExternalToolLoader({ prisma, env, logger, settings: readSettings }),
      bus,
      queues,
    }),
  });
}
