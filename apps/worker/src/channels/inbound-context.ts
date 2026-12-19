import { type ChannelInboundUpdate, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type QueueRegistry } from '@exocortex/queue';

import { type ChannelVoice } from './inbound-voice';
import { queueReply, type ReplyTarget } from './replies';
import { type TelegramClient } from './telegram-api';

/**
 * What every step of the inbound channel needs (issue #211, ADR-134): the
 * dependencies, the clock and the job's correlation id, passed as one value
 * so the steps can be plain functions.
 */

export interface ChannelInboundDependencies {
  prisma: PrismaClient;
  queues: QueueRegistry;
  /** The REST API as one person; null without `SERVICE_TOKEN_SECRET`. */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  /**
   * The one route that redeems an approval button (ADR-137), with a token no
   * other route takes; null or absent refuses every press as not valid.
   */
  approvalClientFor?: ((userId: string) => ExocortexApiClient) | null;
  appUrl: string;
  logger: Logger;
  /** For the typing indicator (ADR-135); null or absent without a bot token. */
  telegram?: TelegramClient | null;
  /** Hearing voice messages (ADR-136); null or absent refuses them as switched off. */
  voice?: ChannelVoice | null;
  now?: () => Date;
}

export interface InboundContext {
  dependencies: ChannelInboundDependencies;
  prisma: PrismaClient;
  now: () => Date;
  correlationId: string;
}

export type UpdateRow = ChannelInboundUpdate;

export interface Settlement {
  status: 'DONE' | 'IGNORED' | 'FAILED' | 'WAITING';
  outcome: string;
  userId?: string | null;
  conversationId?: string | null;
  runId?: string | null;
}

/** Writes where messages ended. Once in a conversation or refused, their words are dropped. */
export async function settle(
  context: InboundContext,
  rowIds: string[],
  data: Settlement,
): Promise<void> {
  const ended = data.status !== 'WAITING';
  await context.prisma.channelInboundUpdate.updateMany({
    where: { id: { in: rowIds } },
    data: {
      status: data.status,
      outcome: data.outcome,
      ...(data.userId === undefined ? {} : { userId: data.userId }),
      ...(data.conversationId === undefined ? {} : { conversationId: data.conversationId }),
      ...(data.runId === undefined ? {} : { runId: data.runId }),
      // A document's name goes with the words; the file itself, if it
      // went, is the conversation's now.
      ...(ended ? { text: null, fileName: null, processedAt: context.now() } : {}),
    },
  });
}

/** One sentence from the bot about one received message, stored once however often it is asked for. */
export async function reply(
  context: InboundContext,
  row: UpdateRow,
  target: ReplyTarget,
  text: string,
  suffix = 'reply',
): Promise<void> {
  await queueReply(context.dependencies, {
    key: `update-${row.id}-${suffix}`,
    target,
    text,
    correlationId: context.correlationId,
  });
}

/** Settles one message and answers it, the shape most commands and refusals share. */
export async function settleAndReply(
  context: InboundContext,
  row: UpdateRow,
  settlement: Settlement,
  target: ReplyTarget,
  text: string,
): Promise<void> {
  await settle(context, [row.id], settlement);
  await reply(context, row, target, text);
}

/** The open run of a conversation, if one is. */
export async function openRunOf(
  context: InboundContext,
  conversationId: string | null,
): Promise<{ id: string; createdAt: Date } | null> {
  if (conversationId === null) return null;
  return context.prisma.aiRun.findFirst({
    where: { conversationId, status: { in: ['PENDING', 'RUNNING'] } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, createdAt: true },
  });
}
