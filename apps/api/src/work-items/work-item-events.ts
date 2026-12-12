import { type WorkItemParticipant } from '@exocortex/contracts';
import { type PrismaTransactionClient } from '@exocortex/database';

import { currentForeignOrigins } from '../common/correlation';

import { type WorkItemActor } from './work-item-actor';
import { type WorkItemEventDraft } from './work-item-changes';
import { PARTICIPANT_TO_PRISMA } from './work-item-mapper';

/**
 * Writing a work item's history (issue #138, ADR-066).
 *
 * Always inside the transaction of the change, so the history never says
 * something happened that was rolled back.
 */

export function eventActor(workItemId: string, actor: WorkItemActor, correlationId: string) {
  return {
    workItemId,
    actorKind: PARTICIPANT_TO_PRISMA[actor.kind],
    actorId: actor.userId,
    agentLabel: actor.agentLabel,
    correlationId,
  };
}

export async function writeEvents(
  tx: PrismaTransactionClient,
  workItemId: string,
  actor: WorkItemActor,
  events: readonly WorkItemEventDraft[],
  correlationId: string,
): Promise<void> {
  await markForeignReport(tx, workItemId, actor);
  const base = eventActor(workItemId, actor, correlationId);
  const now = Date.now();
  // Explicit timestamps one millisecond apart, so the lines of one change
  // keep the order they were planned in when sorted by time.
  for (const [index, event] of events.entries()) {
    await tx.workItemEvent.create({
      data: { ...base, kind: event.kind, data: event.data, createdAt: new Date(now + index) },
    });
  }
}

/**
 * Marks the work as carrying foreign text when a run that has read some
 * changes it (issue #397): its result, a note, a working state, a question's
 * state, the goal of a part it hands on. Every later run that is handed those
 * words reads them as foreign, so a paragraph from the web cannot reach a
 * directly writing run by being written into a report first. A mark is only
 * ever added, by the request of a run's own service token; nothing here takes
 * one away, because only a person rewriting the whole report could vouch for
 * it, and nobody does that by accident.
 */
export async function markForeignReport(
  tx: PrismaTransactionClient,
  workItemId: string,
  actor: WorkItemActor,
): Promise<void> {
  if (actor.kind !== 'assistant') return;
  const origins = currentForeignOrigins();
  if (origins.length === 0) return;
  await tx.$executeRaw`
    UPDATE "work_item"
    SET "foreignOrigins" = ARRAY(
      SELECT DISTINCT origin FROM unnest("foreignOrigins" || ${[...origins]}::text[]) AS origin
      ORDER BY origin
    )
    WHERE "id" = ${workItemId}
      AND NOT ("foreignOrigins" @> ${[...origins]}::text[])`;
}

/**
 * The parent's line for a part handed on (issue #144): it names the child,
 * and moves the parent up its list like any other change would.
 */
export async function writeDelegatedEvent(
  tx: PrismaTransactionClient,
  input: {
    parentId: string;
    childId: string;
    actor: WorkItemActor;
    correlationId: string;
    assignee: WorkItemParticipant | null;
  },
): Promise<void> {
  const { parentId, childId, assignee } = input;
  await tx.workItem.update({ where: { id: parentId }, data: { updatedAt: new Date() } });
  await writeEvents(
    tx,
    parentId,
    input.actor,
    [{ kind: 'DELEGATED', data: { childId, ...(assignee === null ? {} : { assignee }) } }],
    input.correlationId,
  );
}
