import {
  AI_CONVERSATION_COMPACTION_LEASE_MS,
  type AiConversationCompactionError,
  type QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { type AiSideCharge, type PrismaClient } from '@exocortex/database';
import { type JobHandler, type RedisEventBus } from '@exocortex/queue';

import { compactOnRequest } from '../compaction';
import { chooseCompanion, type CompanionProviderFor, countedCompanion } from '../companion';

export interface ConversationCompactionDependencies {
  prisma: PrismaClient;
  bus: RedisEventBus;
  settings: (workspaceId?: string) => Promise<Settings>;
  /**
   * The same resolution an AI run uses, as the person who asked, so the
   * connection their next message would use pays (ADR-090, ADR-091, ADR-129).
   */
  providerFor: CompanionProviderFor;
  /** Counts the call, which has no run (issue #462); absent in tests. */
  charge?: AiSideCharge;
}

/**
 * Summarises a conversation's history because somebody asked for it (issue
 * #287), and frees the conversation again whatever came of it.
 *
 * The request is the row's `compactRequestedAt`: a job that finds it cleared
 * or older than the lease does nothing, because the conversation has already
 * been given back to its owner and new messages may have arrived since. The
 * outcome is told twice, as `compactionError` on the row (what a reader of
 * the conversation sees later, an agent included) and as an event (what the
 * open panel shows now).
 */
export function createConversationCompactionProcessor(
  dependencies: ConversationCompactionDependencies,
): JobHandler<typeof QUEUE_NAMES.conversationCompaction> {
  const { prisma, bus } = dependencies;

  return async ({ payload, logger }) => {
    const conversation = await prisma.aiConversation.findUnique({
      where: { id: payload.conversationId },
      select: { id: true, compactRequestedAt: true },
    });
    const requestedAt = conversation?.compactRequestedAt ?? null;
    if (
      conversation === null ||
      requestedAt === null ||
      Date.now() - requestedAt.getTime() > AI_CONVERSATION_COMPACTION_LEASE_MS
    ) {
      logger.info('Requested compaction skipped: the request is gone or has expired', {
        conversationId: payload.conversationId,
      });
      return { outcome: 'skipped' };
    }

    const settle = async (error: AiConversationCompactionError | null): Promise<void> => {
      // Only the request this job was for: a newer one belongs to its own job.
      await prisma.aiConversation.updateMany({
        where: { id: conversation.id, compactRequestedAt: requestedAt },
        data: { compactRequestedAt: null, compactionError: error },
      });
      if (error === null) return;
      await bus.publish({
        type: 'ai.conversation.compaction_failed',
        workspaceId: payload.workspaceId,
        correlationId: payload.correlationId,
        emittedAt: new Date().toISOString(),
        payload: { conversationId: conversation.id, errorCode: error },
      });
    };

    try {
      const settings = await dependencies.settings(payload.workspaceId);
      // The same choice a run makes: a configured compaction model is an
      // OpenRouter slug, so it never goes to a subscription endpoint; on a
      // person's own subscription with no OpenRouter connection of theirs,
      // the conversation's own model summarises (issue #406, stage 3).
      const companion = await chooseCompanion({
        providerFor: dependencies.providerFor,
        workspaceId: payload.workspaceId,
        purpose: 'compaction',
        userId: payload.userId,
        provider: payload.provider,
        model: payload.model,
        smallModel: settings['ai.compactionModelSlug'],
      });
      if (!companion.ok) {
        logger.warn('Requested compaction refused: no connection may pay for it', {
          conversationId: conversation.id,
          reason: companion.reason,
        });
        const error = companion.reason === 'key_unreadable' ? 'key_unreadable' : 'provider_failed';
        await settle(error);
        return { outcome: error };
      }
      const provider = countedCompanion(companion, 'compaction', dependencies.charge);

      const result = await compactOnRequest({
        prisma,
        provider,
        bus,
        conversationId: conversation.id,
        workspaceId: payload.workspaceId,
        summaryModel: companion.model,
        correlationId: payload.correlationId,
      });

      if (result.outcome === 'provider_failed') {
        logger.warn('Requested compaction failed at the summariser', {
          conversationId: conversation.id,
          reason: result.reason,
        });
      } else {
        logger.info('Requested compaction finished', {
          conversationId: conversation.id,
          outcome: result.outcome,
          summarizedMessages: result.outcome === 'compacted' ? result.summarizedMessages : 0,
        });
      }
      await settle(result.outcome === 'compacted' ? null : result.outcome);
      return { outcome: result.outcome };
    } catch (error) {
      // An infrastructure error: the conversation must not stay held until
      // the lease runs out, and the panel must hear that nothing came of it.
      await settle('abandoned').catch(() => undefined);
      throw error;
    }
  };
}
