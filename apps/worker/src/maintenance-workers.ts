import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { hasDeploymentKey } from './ai-key';
import { createMaintenanceProcessor } from './processors/maintenance';
import { type QueueWorker } from './queue-workers';
import { type WorkerRuntime } from './runtime';

/**
 * The housekeeping sweeps, one at a time, and beside them the one sweep that
 * waits for a model (issue #156). On the same queue it would stand in front of
 * the outbox, which is dispatched there every five seconds.
 */
export function startMaintenanceWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  const { prisma, queues, storage, bus, search, readSettings } = runtime;
  const handler = createMaintenanceProcessor({
    prisma,
    queues,
    storage,
    bus,
    search,
    settings: readSettings,
    openRouterBaseUrl: env.OPENROUTER_BASE_URL,
    deploymentEmbeds: hasDeploymentKey(env),
    appUrl: env.APP_URL,
  });
  const worker = { redisUrl: env.REDIS_URL, logger, concurrency: 1, handler };
  return [
    createTypedWorker({ name: QUEUE_NAMES.maintenance, ...worker }),
    createTypedWorker({ name: QUEUE_NAMES.embeddingBackfill, ...worker }),
  ];
}
