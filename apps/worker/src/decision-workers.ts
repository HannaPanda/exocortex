import { chargedDecisions, type DecisionProvider, OpenRouterDecisionProvider } from '@exocortex/ai';
import { type WorkerEnv } from '@exocortex/config';
import { QUEUE_NAMES } from '@exocortex/contracts';
import {
  type AiSideCharge,
  createDecisionRecorder,
  type DecisionRecorder,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { createTypedWorker } from '@exocortex/queue';

import { AiConnectionRefusedError, WorkspaceKeyUnreadableError } from './ai-key';
import { createDecisionShadowProcessor } from './processors/decision-shadow';
import { type WorkerRuntime } from './runtime';
import { type WorkspaceDecisions } from './workspace-decisions';

/**
 * Who answers the tool routing (issue #206): OpenRouter's Decisions API with
 * the key that pays for the run, or nobody under the mock provider and
 * without a key, which the routing records as a fallback.
 */
export function decisionProviderFactory(
  env: WorkerEnv,
  logger: Logger,
  charge: AiSideCharge,
): (apiKey: string) => DecisionProvider | null {
  return (apiKey) =>
    env.AI_PROVIDER !== 'openrouter' || apiKey.length === 0
      ? null
      : chargedDecisions(
          new OpenRouterDecisionProvider({
            apiKey,
            baseUrl: env.OPENROUTER_BASE_URL,
            logger,
            appUrl: env.APP_URL,
          }),
          charge('decision', apiKey !== (env.OPENROUTER_API_KEY ?? '')),
        );
}

/**
 * The Decisions API for background work (issue #406, stage 3): screening a
 * file's text, the search and memory shadows. Asked per workspace and per job,
 * so the resolver, as `system`, says whose key pays for this content (issue
 * #418). `null` when nobody may pay, under the mock provider or without a key:
 * a file then stays foreign and a shadow measures nothing.
 */
export function createWorkspaceDecisions(
  env: WorkerEnv,
  logger: Logger,
  input: { keyFor: (workspaceId: string) => Promise<string>; charge: AiSideCharge },
): WorkspaceDecisions {
  const build = decisionProviderFactory(env, logger, input.charge);
  return async (workspaceId) => {
    if (env.AI_PROVIDER !== 'openrouter') return null;
    try {
      return build(await input.keyFor(workspaceId));
    } catch (error: unknown) {
      if (error instanceof AiConnectionRefusedError || error instanceof WorkspaceKeyUnreadableError)
        return null;
      throw error;
    }
  };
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
 * call per search, paid as the resolver says for `system` (issues #406,
 * #418), one record, nothing sent back.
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
      decisionsIn: runtime.backgroundDecisions('decision'),
      settings: runtime.readSettings,
      record: decisionRecorder(runtime, logger),
    }),
  });
}
