import { type DecisionProvider, OpenRouterDecisionProvider } from '@exocortex/ai';
import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import { createDecisionRecorder, type DecisionRecorder } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { createDecisionShadowProcessor } from './processors/decision-shadow';
import { type WorkerRuntime } from './runtime';

/**
 * Who answers the tool routing (issue #206): OpenRouter's Decisions API with
 * the key that pays for the run, or nobody under the mock provider and
 * without a key, which the routing records as a fallback.
 */
export function decisionProviderFactory(
  env: WorkerEnv,
  logger: Logger,
): (apiKey: string) => DecisionProvider | null {
  return (apiKey) =>
    env.AI_PROVIDER !== 'openrouter' || apiKey.length === 0
      ? null
      : new OpenRouterDecisionProvider({
          apiKey,
          baseUrl: env.OPENROUTER_BASE_URL,
          logger,
          appUrl: env.APP_URL,
        });
}

/** What the shutdown path needs from a started worker (`QueueWorker` in `queue-workers.ts`). */
interface StartedWorker {
  worker: { close: () => Promise<void> };
  connection: { quit: () => Promise<unknown> };
}

/** Writes a decision record and logs, never throws, a write that failed (issue #108). */
export function decisionRecorder(runtime: WorkerRuntime, logger: Logger): DecisionRecorder {
  return createDecisionRecorder({
    prisma: runtime.prisma,
    onError: (error, record) =>
      logger.warn('Decision record could not be written', {
        useCase: record.useCase,
        reason: error instanceof Error ? error.message : String(error),
      }),
  });
}

/**
 * Searches judged in shadow mode (issue #108, ADR-127): one Decisions API
 * call per search on the deployment's key, one record, nothing sent back.
 * Concurrency 2 and one attempt: nobody waits for it, and a retry would pay
 * twice for a measurement.
 */
export function startDecisionShadowWorker(
  env: WorkerEnv,
  runtime: WorkerRuntime,
  logger: Logger,
): StartedWorker {
  return createTypedWorker({
    name: QUEUE_NAMES.decisionShadow,
    redisUrl: env.REDIS_URL,
    logger,
    concurrency: 2,
    handler: createDecisionShadowProcessor({
      decisions: decisionProviderFactory(env, logger)(env.OPENROUTER_API_KEY ?? ''),
      settings: runtime.readSettings,
      record: decisionRecorder(runtime, logger),
    }),
  });
}
