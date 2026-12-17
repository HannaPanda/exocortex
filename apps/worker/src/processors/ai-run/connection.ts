import { type AiProvider } from '@exocortex/ai';
import { type QUEUE_NAMES } from '@exocortex/contracts';
import { type AiRun, type PrismaClient } from '@exocortex/database';
import { type JobContext, type RedisEventBus } from '@exocortex/queue';

import {
  AI_KEY_UNREADABLE,
  AiConnectionRefusedError,
  type ResolvedRunProvider,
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
} | null> {
  const { run, timeline } = input;
  const personal: PersonalConnectionState = { ordered: false, fallbacks: 0, tried: 0 };
  try {
    const resolved = await input.dependencies.providerFor(run.workspaceId, run.provider, 'chat', {
      principal: { kind: 'user', userId: run.createdById },
      connectionId: run.connectionId,
      model: run.model,
      onFallback: (event) => {
        personal.tried += 1;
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
    if (primary?.scope !== 'USER') return { provider, key, openRouter, personal: null };
    personal.ordered = resolved.fallbacks?.ordered ?? false;
    personal.fallbacks = resolved.fallbacks?.steps.length ?? 0;
    return { provider, key, openRouter, personal };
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
