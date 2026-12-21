import { callApprovalSubjectSchema } from '@exocortex/contracts';

import { type MaintenanceTask } from './context';

const BATCH = 200;

/**
 * Settles approvals of refused calls nobody may give any more (issue #427,
 * ADR-141): their day ran out (`expired`), or the chat they wait in was
 * deleted (`conversation_deleted`, the run lost its conversation). Obsolete,
 * never resolved: a call approved late approves a world that has moved on,
 * and one whose chat is gone has nobody to tell what happened. The API asks
 * the same two questions when somebody answers, so this sweep only tidies
 * the inbox; it never decides alone whether a call runs.
 */
export const expireCallApprovals: MaintenanceTask = async ({ prisma, bus, payload, logger }) => {
  const open = await prisma.attentionItem.findMany({
    where: { status: 'OPEN', subject: { path: ['kind'], equals: 'call' } },
    select: {
      id: true,
      workspaceId: true,
      subject: true,
      aiRun: { select: { conversationId: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
  });
  const now = Date.now();
  const due = open.flatMap((item) => {
    const subject = callApprovalSubjectSchema.safeParse(item.subject);
    if (item.aiRun?.conversationId == null) return [{ item, reason: 'conversation_deleted' }];
    if (!subject.success || Date.parse(subject.data.expiresAt) <= now) {
      return [{ item, reason: 'expired' }];
    }
    return [];
  });
  let settled = 0;
  for (const { item, reason } of due) {
    const done = await prisma.attentionItem.updateMany({
      where: { id: item.id, status: 'OPEN' },
      data: {
        status: 'OBSOLETE',
        settledAt: new Date(),
        settledByKind: null,
        settledById: null,
        resolution: { reason },
      },
    });
    if (done.count === 0) continue;
    settled += 1;
    await bus.publish({
      type: 'attention.changed',
      workspaceId: item.workspaceId,
      correlationId: payload.correlationId,
      emittedAt: new Date().toISOString(),
      payload: { attentionItemIds: [item.id], action: 'settled' },
    });
  }
  if (settled > 0) logger.info('Approvals of calls settled as obsolete', { settled });
};
