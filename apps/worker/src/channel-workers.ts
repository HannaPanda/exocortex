import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { createChannelDeliveryProcessor } from './channels/delivery';
import { createChannelInboundProcessor } from './channels/inbound';
import { createTelegramClient } from './channels/telegram-api';
import { type QueueWorker } from './queue-workers';
import { type WorkerRuntime } from './runtime';

/**
 * The messaging channels (issue #211, ADR-134): what arrives, and what goes
 * out. Each one at a time. A link's messages are matched, held behind a run
 * and posted in order by one job after another rather than by two that race;
 * a delivery never waits inside its job, it queues its next try instead, so
 * one queue at concurrency one is not a bottleneck.
 */
export function startChannelWorkers(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker[] {
  const { prisma, queues, apiClientFor, storage } = runtime;
  const telegram =
    env.TELEGRAM_BOT_TOKEN === undefined
      ? null
      : createTelegramClient({
          token: env.TELEGRAM_BOT_TOKEN,
          baseUrl: env.TELEGRAM_API_BASE_URL,
        });
  return [
    createTypedWorker({
      name: QUEUE_NAMES.channelInbound,
      redisUrl: env.REDIS_URL,
      logger,
      concurrency: 1,
      handler: createChannelInboundProcessor({
        prisma,
        queues,
        apiClientFor: apiClientFor === null ? null : (userId) => apiClientFor(userId),
        appUrl: env.APP_URL,
        logger,
        telegram,
      }),
    }),
    createTypedWorker({
      name: QUEUE_NAMES.channelDelivery,
      redisUrl: env.REDIS_URL,
      logger,
      concurrency: 1,
      handler: createChannelDeliveryProcessor({
        prisma,
        queues,
        telegram,
        appUrl: env.APP_URL,
        logger,
        storage,
      }),
    }),
  ];
}
