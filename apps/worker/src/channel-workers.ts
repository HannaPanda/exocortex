import { createSpeechEngine } from '@exocortex/ai';
import { parseCredentialKey } from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { buildChannelApprovalClientFactory } from './api-access';
import { createChannelDeliveryProcessor } from './channels/delivery';
import { createChannelInboundProcessor } from './channels/inbound';
import { createTelegramClient } from './channels/telegram-api';
import { type QueueWorker } from './queue-workers';
import { type WorkerRuntime } from './runtime';
import { transcribe, transcriptionGateFor } from './transcription/transcribe';
import { transcriptionDependencies } from './transcription/workers';

/** Null when this worker cannot read stored keys; an answer is then words only (ADR-143). */
function speechEncryptionKey(env: WorkerEnv): Buffer | null {
  try {
    return parseCredentialKey(env.CREDENTIAL_ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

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
  // Voice messages (ADR-136): the same gate and call as the browser's queue.
  const transcription = transcriptionDependencies(env, runtime, logger);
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
        approvalClientFor: buildChannelApprovalClientFactory(env),
        appUrl: env.APP_URL,
        logger,
        telegram,
        voice: {
          gate: (input) => transcriptionGateFor(transcription, input),
          transcribe: (input) => transcribe(transcription, input),
        },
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
        voice: {
          readSettings: (workspaceId) => runtime.readSettings(workspaceId),
          engineFor: (apiKey) => createSpeechEngine({ providerId: env.AI_PROVIDER, apiKey }),
          encryptionKey: speechEncryptionKey(env),
        },
        approvalButtonTtlMs: env.TELEGRAM_APPROVAL_BUTTON_TTL_SECONDS * 1000,
      }),
    }),
  ];
}
