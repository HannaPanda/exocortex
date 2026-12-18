import { QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { queueReply } from './replies';

/**
 * A run ended; tell the channel it came from (issue #211, ADR-134).
 *
 * Only a run a channel message started is answered on the channel: one the
 * person started in the browser stays in the browser, even in the same
 * conversation. Whichever way the run came, messages that waited behind it
 * on a channel are posted now.
 *
 * Never throws: a messenger that could not be told must not turn a finished
 * answer into a failed run.
 */
export async function announceRunToChannel(input: {
  prisma: PrismaClient;
  queues: QueueRegistry;
  run: { id: string; createdById: string; conversationId: string | null };
  status: 'COMPLETED' | 'FAILED' | 'TIMED_OUT' | 'CANCELLED';
  correlationId: string;
  logger: { warn: (message: string, context?: Record<string, unknown>) => void };
}): Promise<void> {
  const { prisma, queues, run, status } = input;
  if (run.conversationId === null) return;
  try {
    const origin = await prisma.channelInboundUpdate.findFirst({
      where: { runId: run.id },
      select: { id: true },
    });
    if (origin !== null && status !== 'CANCELLED') {
      await queueReply(
        { prisma, queues },
        {
          key: `run-${run.id}`,
          target: { userId: run.createdById },
          text: '',
          kind: status === 'COMPLETED' ? 'run_answer' : 'run_failed',
          runId: run.id,
          correlationId: input.correlationId,
        },
      );
    }
    const binding = await prisma.channelBinding.findFirst({
      where: { conversationId: run.conversationId, userId: run.createdById },
      select: { id: true },
    });
    if (binding !== null) {
      await queues.enqueue(QUEUE_NAMES.channelInbound, {
        correlationId: input.correlationId,
        kind: 'drain',
        bindingId: binding.id,
      });
    }
  } catch (error) {
    input.logger.warn('Could not tell the channel about a finished run', {
      runId: run.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
