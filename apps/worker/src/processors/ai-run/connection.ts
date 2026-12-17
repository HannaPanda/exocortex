import { type AiProvider } from '@exocortex/ai';
import { type QUEUE_NAMES } from '@exocortex/contracts';
import { type AiRun, type PrismaClient } from '@exocortex/database';
import { type JobContext, type RedisEventBus } from '@exocortex/queue';

import {
  AI_KEY_UNREADABLE,
  AiConnectionRefusedError,
  billingColumns,
  billingOf,
  type ResolvedRunProvider,
  type RunBilling,
  type RunIdentity,
  WorkspaceKeyUnreadableError,
} from '../../ai-key';

import { refuseRun } from './admission';
import { type PersonalConnectionState } from './execution-types';
import { type RunTimeline } from './timeline';

/** The error code of a run no provider connection may pay for (issue #406). */
export const AI_CONNECTION_REFUSED = 'ai_connection_refused';

/**
 * The provider and the key for a run, or `null` when the run was refused
 * before anything was sent: the workspace or the person has a key that this
 * deployment cannot read (issue #260, ADR-091), or no connection may pay for
 * it at all (issue #406: a person's own connection switched off or deleted
 * while the run waited, a model only a person's own connection serves). Nothing
 * steps in for either, the subscription presets included: their fallback
 * turns and the routing question would be paid for by somebody else's key,
 * which is the bill nobody agreed to. Any other failure is thrown as before.
 *
 * The run acts for the person who asked for it (`createdById`), whoever
 * queued it: the browser, a token over MCP, or a run carried on after a
 * question, a proposal or a subtask. The connection the API pinned when it
 * queued the run is named explicitly, so a deleted one is refused.
 */
export async function resolveRunProvider(input: {
  dependencies: {
    prisma: PrismaClient;
    bus: RedisEventBus;
    providerFor: (
      workspaceId: string,
      providerId: string | undefined,
      purpose: 'chat',
      identity?: RunIdentity,
    ) => Promise<Omit<ResolvedRunProvider, 'openRouter'> & { openRouter?: AiProvider }>;
  };
  run: AiRun;
  payload: JobContext<typeof QUEUE_NAMES.ai>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.ai>['logger'];
  timeline: RunTimeline;
}): Promise<{
  provider: AiProvider;
  key: ResolvedRunProvider['key'];
  openRouter?: AiProvider;
  personal: PersonalConnectionState | null;
  /** Who pays for the run's own turns, written on the row when it starts (stage 4). */
  billing: RunBilling | null;
  /** Who pays when a shared subscription falls back to OpenRouter (ADR-083). */
  subscriptionFallback: RunBilling | null;
} | null> {
  const { run, timeline } = input;
  const personal: PersonalConnectionState = { ordered: false, fallbacks: 0, tried: 0 };
  // The connection the run was queued against is a pin only while it is the
  // person's own: once the worker has written who paid (stage 4), a run that
  // was paid by a workspace or the deployment and is executed again resolves
  // by policy, as it did the first time.
  const pinned = run.billingScope === null || run.billingScope === 'USER' ? run.connectionId : null;
  try {
    const resolved = await input.dependencies.providerFor(run.workspaceId, run.provider, 'chat', {
      principal: { kind: 'user', userId: run.createdById },
      connectionId: pinned,
      model: run.model,
      onFallback: (event) => {
        personal.tried += 1;
        // The person's own connection that stepped in pays from this turn on
        // (issue #406, stage 4). Best effort: a missed row update misreports a
        // bill and must never fail the answer.
        void input.dependencies.prisma.aiRun
          .update({
            where: { id: run.id },
            data: billingColumns({
              connectionId: event.connection.id,
              scope: event.connection.scope,
              reason: 'personal_fallback',
            }),
          })
          .catch((error: unknown) => {
            input.logger.warn('Could not record which own connection stepped in', {
              runId: run.id,
              reason: error instanceof Error ? error.message : String(error),
            });
          });
        timeline.record({
          kind: 'connection',
          data: {
            step: 'fallback',
            scope: event.connection.scope,
            provider: event.connection.provider,
            connectionId: event.connection.id,
            reason: 'fallback',
            fromProvider: event.fromProvider,
            status: event.status,
            model: event.model === run.model ? null : event.model,
            fallbacks: 0,
            skipped: 0,
          },
        });
      },
    });
    const primary = resolved.primary;
    if (primary !== undefined) {
      timeline.record({
        kind: 'connection',
        data: {
          step: 'chosen',
          scope: primary.scope,
          provider: primary.provider,
          connectionId: primary.id,
          reason: primary.reason,
          fromProvider: null,
          status: null,
          model: null,
          fallbacks: resolved.fallbacks?.steps.length ?? 0,
          skipped: resolved.fallbacks?.skipped.length ?? 0,
        },
      });
    }
    const { provider, key, openRouter } = resolved;
    recordCompanion(timeline, primary, key);
    const billing = billingOf(primary);
    if (primary?.scope !== 'USER') {
      // A shared subscription's fallback pays the same payer's OpenRouter
      // connection, which is the companions' key (ADR-083, `sharedRun`).
      const subscriptionFallback =
        primary !== undefined && primary.provider !== 'openrouter' && openRouter !== undefined
          ? billingOf(key.connection)
          : null;
      return { provider, key, openRouter, personal: null, billing, subscriptionFallback };
    }
    personal.ordered = resolved.fallbacks?.ordered ?? false;
    personal.fallbacks = resolved.fallbacks?.steps.length ?? 0;
    return { provider, key, openRouter, personal, billing, subscriptionFallback: null };
  } catch (error: unknown) {
    if (error instanceof AiConnectionRefusedError) {
      await refuseRun({
        prisma: input.dependencies.prisma,
        bus: input.dependencies.bus,
        run,
        payload: input.payload,
        logger: input.logger,
        errorCode: AI_CONNECTION_REFUSED,
        reason: error.message,
        diagnosis: {
          key: 'connectionRefused',
          args: {
            code: error.code,
            provider: error.provider,
            model: run.model,
            scope: error.scope,
          },
        },
      });
      await timeline.flush();
      return null;
    }
    if (!(error instanceof WorkspaceKeyUnreadableError)) throw error;
    await refuseRun({
      prisma: input.dependencies.prisma,
      bus: input.dependencies.bus,
      run,
      payload: input.payload,
      logger: input.logger,
      errorCode: AI_KEY_UNREADABLE,
      reason: error.message,
      diagnosis: { key: 'keyUnreadable', args: { reason: error.reason } },
    });
    return null;
  }
}

/**
 * What the run's companions are paid with (issue #406, stage 4): recorded
 * once, beside the connection the run's own turns use, when it is another one
 * or none at all. A run whose companions share its own connection records
 * nothing more, because the `chosen` step already says it.
 */
function recordCompanion(
  timeline: RunTimeline,
  primary: ResolvedRunProvider['primary'],
  key: ResolvedRunProvider['key'],
): void {
  if (primary === undefined) return;
  const companion = key.connection;
  const leftOut = key.apiKey === '' || companion === undefined;
  if (!leftOut && companion.id === primary.id) return;
  timeline.record({
    kind: 'connection',
    data: {
      step: 'companion',
      scope: leftOut ? primary.scope : companion.scope,
      provider: leftOut ? 'openrouter' : companion.provider,
      // No key at all: nobody may pay for the companions, so they are left out.
      connectionId: leftOut ? null : companion.id,
      reason: leftOut ? 'policy' : companion.reason,
      fromProvider: null,
      status: null,
      model: null,
      fallbacks: 0,
      skipped: 0,
    },
  });
}
