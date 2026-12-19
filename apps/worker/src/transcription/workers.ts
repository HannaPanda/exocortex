import { createTranscriber } from '@exocortex/ai';
import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { type QueueWorker } from '../queue-workers';
import { type WorkerRuntime } from '../runtime';

import { createTranscriptionProcessor } from './processor';
import { type TranscriptionDependencies } from './transcribe';

/**
 * What turning a voice message into text needs (issue #211, ADR-136), built
 * once from the runtime for the browser's queue and Telegram alike. The
 * engine is built per call, because the key it is paid with is the
 * resolver's answer for that call (a person's own, a workspace's or the
 * deployment's), and a cache keyed by a secret is not worth having.
 */
export function transcriptionDependencies(
  env: WorkerEnv,
  runtime: Pick<WorkerRuntime, 'prisma' | 'readSettings' | 'aiKeyFor'>,
  logger: Logger,
): TranscriptionDependencies {
  return {
    prisma: runtime.prisma,
    logger,
    readSettings: (workspaceId) => runtime.readSettings(workspaceId),
    aiKeyFor: runtime.aiKeyFor,
    transcriberFor: (apiKey) =>
      createTranscriber({
        providerId: env.AI_PROVIDER,
        apiKey,
        baseUrl: env.OPENROUTER_BASE_URL,
        appUrl: env.APP_URL,
        logger,
      }),
  };
}

/**
 * The browser's voice messages: concurrency 2, like a picture, because a
 * request waits behind every job and one slow call should not make the next
 * person's run out of time.
 */
export function startTranscriptionWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): QueueWorker {
  return createTypedWorker({
    name: QUEUE_NAMES.transcription,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createTranscriptionProcessor({
      ...transcriptionDependencies(env, runtime, logger),
      storage: runtime.storage,
    }),
  });
}
