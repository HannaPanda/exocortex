import { issueServiceToken } from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import { type Logger } from '@exocortex/logger';
import { createFetchApiClient, type ExocortexApiClient } from '@exocortex/mcp-tools';

import {
  createToolRunner,
  type ToolRunnerFactory,
  type ToolRunnerFactoryInput,
} from './tool-runner';

/**
 * The two ways the worker reaches the REST API as a person (ADR-014): the AI
 * tool loop, and a processor that writes through the API rather than the
 * database. Both hang off `SERVICE_TOKEN_SECRET`, and both are null without
 * it (split out of `runtime.ts`, issue #97).
 */

/**
 * The per-run half of the tool loop, bound to the deployment-wide half.
 *
 * `SERVICE_TOKEN_SECRET` is optional, so an unset secret returns `null` and
 * disables tools rather than crashing boot (R2).
 */
export function buildToolRunnerFactory(env: WorkerEnv, logger: Logger): ToolRunnerFactory | null {
  if (env.SERVICE_TOKEN_SECRET === undefined) return null;
  const serviceTokenSecret = env.SERVICE_TOKEN_SECRET;
  // The per-run half is spread rather than listed field by field: a listed
  // copy silently dropped `offeredDomains` for seven weeks, so every run was
  // offered the keyword selection while its timeline named the routing's
  // choice (found by the harness spike, issue #376).
  return (input: ToolRunnerFactoryInput) =>
    createToolRunner({
      ...input,
      apiUrl: env.API_URL,
      serviceTokenSecret,
      serviceTokenTtlSeconds: env.SERVICE_TOKEN_TTL_SECONDS,
      logger,
    });
}

/**
 * An API client acting as one particular human, for a processor that has to
 * write through the REST API rather than the database (ADR-014).
 *
 * Same seam as the tool loop above: no secret means no client, and the
 * processor reports the feature as unavailable instead of failing per job. A
 * token is minted per call because a job is rare and short, unlike the tool
 * loop's many calls inside one run.
 */
export function buildApiClientFactory(
  env: WorkerEnv,
): ((userId: string, headers?: Readonly<Record<string, string>>) => ExocortexApiClient) | null {
  if (env.SERVICE_TOKEN_SECRET === undefined) return null;
  const serviceTokenSecret = env.SERVICE_TOKEN_SECRET;
  return (userId, headers) =>
    createFetchApiClient({
      baseUrl: env.API_URL,
      token: issueServiceToken({
        secret: serviceTokenSecret,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: env.SERVICE_TOKEN_TTL_SECONDS,
      }).token,
      // The one caller that passes headers is the automation processor,
      // stamping the rule its write came from so the write cannot trigger
      // that rule again (issue #50, ADR-024). The API accepts that header
      // only on a service token, which is the only kind minted here.
      headers,
    });
}

/**
 * An API client acting as one person for one AI run, its token carrying the
 * run's id, signed (issue #237). The routes that hand a batch's material to
 * the worker and take its answers check that claim, so a token minted for one
 * run cannot read or write another's cells. Minted per call, like the factory
 * above, so a batch longer than the token's lifetime never holds a stale one.
 */
export function buildRunApiClientFactory(
  env: WorkerEnv,
): ((userId: string, runId: string) => ExocortexApiClient) | null {
  if (env.SERVICE_TOKEN_SECRET === undefined) return null;
  const serviceTokenSecret = env.SERVICE_TOKEN_SECRET;
  return (userId, runId) =>
    createFetchApiClient({
      baseUrl: env.API_URL,
      token: issueServiceToken({
        secret: serviceTokenSecret,
        userId,
        purpose: 'ai-tools',
        runId,
        ttlSeconds: env.SERVICE_TOKEN_TTL_SECONDS,
      }).token,
    });
}

/**
 * An API client for one route only: redeeming a button pressed under a
 * Telegram notice about an approval (ADR-137). Its token has the purpose
 * `channel-approval`, which `SessionGuard` never accepts, so it opens no
 * other route; and the route accepts no other token, a run's included.
 * Short-lived, minted per press.
 */
export function buildChannelApprovalClientFactory(
  env: WorkerEnv,
): ((userId: string) => ExocortexApiClient) | null {
  if (env.SERVICE_TOKEN_SECRET === undefined) return null;
  const serviceTokenSecret = env.SERVICE_TOKEN_SECRET;
  return (userId) =>
    createFetchApiClient({
      baseUrl: env.API_URL,
      token: issueServiceToken({
        secret: serviceTokenSecret,
        userId,
        purpose: 'channel-approval',
        ttlSeconds: 60,
      }).token,
    });
}

/**
 * An API client for one route only: a run of a work item laying a refused
 * call before the requester (issue #441, ADR-141). Its token has the purpose
 * `call-approval` with the run's id signed into it, which `SessionGuard`
 * never accepts, and the route accepts no other token. Minted per call.
 */
export function buildCallApprovalClientFactory(
  env: WorkerEnv,
): ((userId: string, runId: string) => ExocortexApiClient) | null {
  if (env.SERVICE_TOKEN_SECRET === undefined) return null;
  const serviceTokenSecret = env.SERVICE_TOKEN_SECRET;
  return (userId, runId) =>
    createFetchApiClient({
      baseUrl: env.API_URL,
      token: issueServiceToken({
        secret: serviceTokenSecret,
        userId,
        purpose: 'call-approval',
        runId,
        ttlSeconds: 60,
      }).token,
    });
}
