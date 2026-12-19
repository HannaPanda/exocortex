import { type WorkspaceAccessService } from '@exocortex/auth';
import { aiRunIsRequesterOnly } from '@exocortex/contracts';
import { type Prisma } from '@exocortex/database';

import { AppError } from '../common/app-error';

/** The columns that decide who may reach a run. */
export const RUN_ACCESS_SELECT = {
  workspaceId: true,
  createdById: true,
  kind: true,
  workItemId: true,
  evalAttemptId: true,
} as const;

interface RunAccessRow {
  workspaceId: string;
  createdById: string;
  kind: string;
  workItemId: string | null;
  evalAttemptId: string | null;
}

/**
 * The one gate in front of every route that reads or steers a run by its id
 * (issue #357). A run that belongs to the person who asked answers anybody
 * else exactly like a run that does not exist, before membership is even
 * asked, so neither a member nor an admin nor a stranger learns that it is
 * there. The requester still needs their membership; a shared run (work item,
 * eval attempt, column fill) keeps asking for membership alone.
 */
export async function requireRunReader<Row extends RunAccessRow>(
  access: WorkspaceAccessService,
  run: Row | null,
  userId: string,
): Promise<Row> {
  if (run === null) throw AppError.notFound('AI run');
  if (aiRunIsRequesterOnly(run) && run.createdById !== userId) {
    throw AppError.notFound('AI run');
  }
  await access.requireRole(run.workspaceId, userId);
  return run;
}

/**
 * The person a run belongs to alone (ADR-108), or null for a run its
 * workspace shares. What such a run leaves behind about no work item, a
 * question or a proposal, is that person's too (issue #420).
 */
export function privateRunOwner(run: Omit<RunAccessRow, 'workspaceId'> | null): string | null {
  if (run === null) return null;
  return aiRunIsRequesterOnly(run) ? run.createdById : null;
}

/**
 * `privateRunOwner` as a filter on runs: a run that is somebody else's alone.
 * A list puts it under `NOT`, beside "about no work item", to leave out what
 * such a run made.
 */
export function othersPrivateRun(userId: string): Prisma.AiRunWhereInput {
  return {
    workItemId: null,
    evalAttemptId: null,
    kind: { not: 'FILL' },
    createdById: { not: userId },
  };
}
