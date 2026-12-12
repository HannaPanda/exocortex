import { parseForeignOrigins, type UntrustedOrigin } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

/**
 * The foreign text a run inherits from its conversation (issue #397,
 * ADR-030): a tool answer an earlier run fenced, a summary of such answers,
 * or a work item's first message that hands on a report written after
 * foreign text. All of it is in this run's context before its first turn, so
 * the run starts as if it had read it itself. Only the messages still in the
 * context count; `/clear` and a compaction retire them.
 */
export async function carriedForeignOrigins(
  prisma: PrismaClient,
  conversationId: string | null,
): Promise<UntrustedOrigin[]> {
  if (conversationId === null) return [];
  const rows = await prisma.aiConversationMessage.findMany({
    where: { conversationId, supersededAt: null, untrustedOrigin: { not: null } },
    select: { untrustedOrigin: true },
    distinct: ['untrustedOrigin'],
  });
  return parseForeignOrigins(rows.flatMap((row) => row.untrustedOrigin ?? []));
}

/**
 * Everything foreign in the prompt before the first turn marks the run
 * before the model sees it: the page's and the chat's uploaded files (issue
 * #56, #223; foreign unless the requester's own upload, screened clean,
 * ADR-096, ADR-102), and what earlier runs of the conversation carried in.
 * Returns the carried origins, which the context record names.
 */
export async function noteForeignBeforeFirstTurn(
  prisma: PrismaClient,
  run: { conversationId: string | null },
  runner: { noteUntrustedContent(origin: UntrustedOrigin): void } | null,
  uploadsForeign: boolean,
): Promise<UntrustedOrigin[]> {
  if (uploadsForeign) runner?.noteUntrustedContent('attachment');
  const carried = await carriedForeignOrigins(prisma, run.conversationId);
  for (const origin of carried) runner?.noteUntrustedContent(origin);
  return carried;
}
