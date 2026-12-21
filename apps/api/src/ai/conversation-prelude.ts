import { estimateMessageTokens } from '@exocortex/ai';
import { type UntrustedOrigin } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

/**
 * What carries a chat on with an answer (issue #275, ADR-103): the system
 * line naming what was asked, and the answers of calls the person approved
 * (issue #427).
 */
export interface ChatAnswerPrelude {
  prelude: string;
  results?: readonly PreludeEntry[];
}

/** A line before the person's message, with the origin of foreign text it carries. */
export interface PreludeEntry {
  content: string;
  untrustedOrigin: UntrustedOrigin | null;
}

/**
 * The answer's system line, then what an approved call answered (issue
 * #427): as the loop hands a tool answer to a model, fenced when foreign and
 * stored with its origin, so every later run reads it as foreign too.
 */
export function answerPrelude(input: { answer?: ChatAnswerPrelude }): PreludeEntry[] {
  if (input.answer === undefined) return [];
  return [
    { content: input.answer.prelude, untrustedOrigin: null },
    ...(input.answer.results ?? []),
  ];
}

/**
 * Writes the system lines before a person's message, each a millisecond
 * apart so they sort before it; foreign text among them (an approved call's
 * answer, issue #427) keeps its origin.
 */
export async function writePrelude(
  prisma: PrismaClient,
  conversationId: string,
  entries: readonly (string | PreludeEntry)[],
  startedAt: Date,
) {
  const written = [];
  for (const [index, entry] of entries.entries()) {
    const { content, untrustedOrigin } =
      typeof entry === 'string' ? { content: entry, untrustedOrigin: null } : entry;
    written.push(
      await prisma.aiConversationMessage.create({
        data: {
          conversationId,
          role: 'SYSTEM',
          content,
          untrustedOrigin,
          estimatedTokens: estimateMessageTokens({ role: 'system', content }),
          createdAt: new Date(startedAt.getTime() + index),
        },
      }),
    );
  }
  return written;
}
