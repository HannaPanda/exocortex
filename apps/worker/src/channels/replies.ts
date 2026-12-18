import { QUEUE_NAMES } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { DEFAULT_LOCALE, type Locale, resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type QueueRegistry } from '@exocortex/queue';

/**
 * Queuing what the bot says (issue #211, ADR-134). A reply is a delivery row
 * first and a job second, keyed so that the same reply to the same message is
 * never stored twice, whichever job asks for it.
 */

export type ChannelTranslator = ReturnType<typeof serverTranslator<'channels'>>;

export function channelTranslator(locale: Locale): ChannelTranslator {
  return serverTranslator(locale, 'channels');
}

/** The person's own language, or the deployment's for a sender nobody knows. */
export async function localeOf(
  prisma: Pick<PrismaClient, 'user'>,
  userId: string | null,
): Promise<Locale> {
  if (userId === null) return DEFAULT_LOCALE;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return resolveLocale({ preference: user?.locale ?? null });
}

/** Where a conversation continues in the browser. */
export function conversationUrl(appUrl: string, conversationId: string | null): string {
  const base = appUrl.replace(/\/$/, '');
  return conversationId === null ? `${base}/chats` : `${base}/chats?fortsetzen=${conversationId}`;
}

export interface ReplyTarget {
  /** The person: the chat is read from their link when the reply is sent. */
  userId?: string;
  /** Only for a sender without a link: the chat that just wrote, and no other. */
  externalChatId?: string;
}

/**
 * Stores one message from the bot and queues its delivery. `key` makes it
 * idempotent: a second call with the same key stores nothing and queues
 * nothing, so a repeated job never answers twice.
 */
export async function queueReply(
  dependencies: { prisma: PrismaClient; queues: QueueRegistry },
  input: {
    key: string;
    target: ReplyTarget;
    text: string;
    kind?: 'reply' | 'run_answer' | 'run_failed';
    runId?: string;
    correlationId: string;
  },
): Promise<void> {
  const { prisma, queues } = dependencies;
  const userId = input.target.userId ?? null;
  const externalChatId = userId === null ? (input.target.externalChatId ?? null) : null;
  if (userId === null && externalChatId === null) return;
  const created = await prisma.channelDelivery.createManyAndReturn({
    data: [
      {
        channel: 'TELEGRAM',
        idempotencyKey: input.key,
        userId,
        externalChatId,
        kind: input.kind ?? 'reply',
        runId: input.runId ?? null,
        text: input.kind === undefined || input.kind === 'reply' ? input.text : null,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  const row = created[0];
  if (row === undefined) return;
  await queues.enqueue(QUEUE_NAMES.channelDelivery, {
    correlationId: input.correlationId,
    deliveryId: row.id,
  });
}
