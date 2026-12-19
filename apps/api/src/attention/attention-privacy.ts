import { type WorkspaceAccessService } from '@exocortex/auth';
import { aiRunIsRequesterOnly, type ListAttentionQuery } from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';

import { requireRunReader, RUN_ACCESS_SELECT } from '../ai/run-access';
import { AppError } from '../common/app-error';
import { currentPageScopeRestriction } from '../common/correlation';

import { type AttentionRow } from './attention-mapper';

/**
 * Who may see an attention item a chat raised (issue #420, ADR-108 addendum).
 *
 * An item a requester-only run raised about no work item is that run's chat's:
 * the run is its requester's alone, what it asks is read out of the
 * conversation, and a blocking answer is posted back as the requester. So it
 * is read by the person chatting and the person it was put to, and answered
 * by the latter alone; everybody else is told it does not exist.
 */

/** The person an item belongs to alone, or null for an item the workspace shares. */
export function privateTo(row: Pick<AttentionRow, 'workItem' | 'aiRun'>): string | null {
  if (row.workItem !== null || row.aiRun === null) return null;
  return aiRunIsRequesterOnly(row.aiRun) ? row.aiRun.createdById : null;
}

/** Whether this reader is one of the two an item that `privateTo` someone may show itself to. */
export function mayReadPrivate(row: AttentionRow, userId: string): boolean {
  const owner = privateTo(row);
  return owner === null || userId === owner || userId === row.recipientId;
}

/**
 * Whether this actor may answer an item that `privateTo` someone: the person
 * it was put to, and for a blocking item (whose answer is posted as the
 * person chatting) only when that is the person chatting. `null` for an item
 * the workspace shares, which the ordinary rule decides.
 */
export function mayAnswerPrivate(row: AttentionRow, userId: string): boolean | null {
  const owner = privateTo(row);
  if (owner === null) return null;
  return row.recipientId === userId && (!row.blocking || userId === owner);
}

/** `privateTo` as a list filter: what is somebody else's chat's is left out. */
export function notPrivateToOthers(userId: string): Prisma.AttentionItemWhereInput {
  return {
    NOT: {
      workItemId: null,
      aiRun: {
        is: {
          workItemId: null,
          evalAttemptId: null,
          kind: { not: 'FILL' },
          createdById: { not: userId },
        },
      },
      OR: [{ recipientId: null }, { recipientId: { not: userId } }],
    },
  };
}

/**
 * What a list request may ask before anything is read.
 *
 * A credential confined to pages is refused, as it is every single item: an
 * item names work, runs and pages across the workspace, and its subject is
 * not what decides who may read it. Naming a run or a chat is reading it, so
 * it is answered like a run or a chat that does not exist for anybody it
 * does not belong to.
 */
export async function assertMayList(
  prisma: PrismaClient,
  access: WorkspaceAccessService,
  query: ListAttentionQuery,
  userId: string,
): Promise<void> {
  if (currentPageScopeRestriction() !== null) {
    throw new AppError(
      'token_scope_exceeded',
      'This credential is limited to certain pages and cannot read the attention list',
    );
  }
  if (query.runId !== undefined) {
    const run = await prisma.aiRun.findUnique({
      where: { id: query.runId },
      select: RUN_ACCESS_SELECT,
    });
    await requireRunReader(access, run, userId);
  }
  if (query.conversationId !== undefined) {
    const conversation = await prisma.aiConversation.findUnique({
      where: { id: query.conversationId },
      select: { createdById: true },
    });
    if (conversation === null || conversation.createdById !== userId) {
      throw AppError.notFound('AI conversation');
    }
  }
}
