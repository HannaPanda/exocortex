import {
  type AgentProfileSnapshot,
  agentProfileSnapshotSchema,
  type CreateWorkItemRequest,
  type RequestAttention,
  type UpdateWorkItemRequest,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient, resolveAgentProfile } from '@exocortex/database';

import { AppError } from '../common/app-error';

import { workItemChain } from './work-item-budget';
import { termsARunMayNotChange } from './work-item-changes';
import { limitsOf, profileNoLooser } from './work-item-delegation-rules';
import { parseCriteria } from './work-item-mapper';

/**
 * What a run of the built-in AI may do to work items (issue #425).
 *
 * The routes that report on delegated work (the PATCH, a note, a checkpoint,
 * a delegation, waiting for children, a question about a work item) are of
 * the `report` request class, so a reading or proposing run reaches them, and
 * a scoped run reaches them after foreign text (ADR-118, ADR-121). That is
 * right for the run's own work and for nothing else. So a run is held here,
 * by the work item it was started on, read from the database through the
 * signed run id of its service token and never from a request:
 *
 * - it reports on its own item and the parts handed on below it, and on no
 *   other item; a chat turn has no item of its own, so it reports on none;
 * - it changes progress, never terms (`termsARunMayNotChange`);
 * - what it hands on, creates or starts runs under a profile no looser than
 *   the one the run itself started under (its `agentProfileSnapshot`);
 * - an eval attempt's run reaches none of it (ADR-074): its attempt is over
 *   when the run is, and a work item, a run or a question to a person would
 *   outlive it.
 *
 * Only the controllers name the run (`fromRun`), so eXocortex's own follow-up
 * work, such as carrying a parent on when its children are back, is never
 * held to a run it happens to execute inside.
 */
export interface WorkItemRunCaller {
  runId: string;
  workspaceId: string;
  /** The work item the run was started on; null for a chat turn or an eval replay. */
  workItemId: string | null;
  /**
   * The work it reports on: its own, or for a turn a person started by
   * typing into a work item's conversation, the one the conversation was
   * started for. Only reporting, asking and settling use it; creating and
   * starting work stay with `workItemId`, so such a turn creates and starts
   * work as the person would.
   */
  reportsOn: string | null;
  evalAttemptId: string | null;
  /** The profile the run started under; null when it runs under none. */
  profile: AgentProfileSnapshot | null;
}

/** The run a request comes from, or null when it comes from a person or an agent's own token. */
export async function loadRunCaller(
  prisma: PrismaClient,
  runId: string | undefined,
): Promise<WorkItemRunCaller | null> {
  if (runId === undefined) return null;
  const run = await prisma.aiRun.findUnique({
    where: { id: runId },
    select: {
      workspaceId: true,
      workItemId: true,
      evalAttemptId: true,
      agentProfileSnapshot: true,
      conversationId: true,
    },
  });
  // The claim is signed, so a missing row is a run deleted under its own
  // feet. Without it nothing says what the run may reach, so it reaches nothing.
  if (run === null) {
    throw new AppError('work_item_outside_run', 'The run this request comes from is gone');
  }
  const snapshot = agentProfileSnapshotSchema.safeParse(run.agentProfileSnapshot);
  return {
    runId,
    workspaceId: run.workspaceId,
    workItemId: run.workItemId,
    reportsOn: run.workItemId ?? (await conversationWork(prisma, run)),
    evalAttemptId: run.evalAttemptId,
    profile: snapshot.success ? snapshot.data : null,
  };
}

/**
 * The work a turn without a work item of its own still belongs to: the one
 * its conversation was started for. A person who types into a work item's
 * conversation is talking about that work, and the turn that answers may
 * report on it as the work's own runs do. A plain chat has none, and an eval
 * replay never inherits one.
 */
async function conversationWork(
  prisma: PrismaClient,
  run: { conversationId: string | null; evalAttemptId: string | null },
): Promise<string | null> {
  if (run.conversationId === null || run.evalAttemptId !== null) return null;
  const first = await prisma.aiRun.findFirst({
    where: { conversationId: run.conversationId, workItemId: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: { workItemId: true },
  });
  return first?.workItemId ?? null;
}

/** An eval attempt's run writes nothing people use (ADR-074). */
export function assertNotEvalReplay(caller: WorkItemRunCaller): void {
  if (caller.evalAttemptId !== null) {
    throw new AppError(
      'eval_replay_refused',
      'An eval attempt reaches no work item, starts no run and asks nobody',
    );
  }
}

/**
 * Whether the target is the work the run reports on or below it. `below`
 * asks about the item the run was started on and leaves that item out: a run
 * starts runs on the parts it handed on, never a second attempt at itself. An item of another workspace reads as missing,
 * as it would to anybody who cannot see it.
 */
export async function assertWithinRunWork(
  prisma: PrismaClient,
  caller: WorkItemRunCaller,
  target: { id: string; workspaceId: string },
  reach: 'own_or_below' | 'below',
): Promise<void> {
  if (target.workspaceId !== caller.workspaceId) throw AppError.notFound('Work item');
  const own = reach === 'below' ? caller.workItemId : caller.reportsOn;
  const position = own === null ? -1 : (await workItemChain(prisma, target.id)).indexOf(own);
  if (position < 0 || (reach === 'below' && position === 0)) {
    throw new AppError(
      'work_item_outside_run',
      'A run reaches only its own work item and the parts handed on below it',
    );
  }
}

/**
 * The profile a piece of work will run under (its own, or else the
 * workspace's default, as `resolveAgentProfile` decides for the worker) is
 * no looser than the run's own (ADR-071, ADR-072). No profile at all is
 * looser than any. A run under no profile holds nothing back.
 */
export async function assertProfileWithinRun(
  prisma: PrismaClient,
  caller: WorkItemRunCaller,
  workspaceId: string,
  agentProfileId: string | null,
): Promise<void> {
  if (caller.profile === null) return;
  const resolved = await resolveAgentProfile(prisma, { workspaceId, agentProfileId });
  if (resolved !== null && profileNoLooser(limitsOf(resolved.row), caller.profile)) return;
  throw new AppError(
    'work_item_profile_looser_than_run',
    'The work would run under a looser agent profile than the run handing it on',
  );
}

/**
 * A report a run makes on a work item: not an eval's, within its own work,
 * and with no term among the fields when it is a change of the item.
 */
export async function assertRunMayReport(
  prisma: PrismaClient,
  fromRun: string | undefined,
  target: { id: string; workspaceId: string; acceptanceCriteria?: Prisma.JsonValue },
  change?: UpdateWorkItemRequest,
): Promise<void> {
  const caller = await loadRunCaller(prisma, fromRun);
  if (caller === null) return;
  assertNotEvalReplay(caller);
  await assertWithinRunWork(prisma, caller, target, 'own_or_below');
  if (change === undefined) return;
  const refused = termsARunMayNotChange(change, parseCriteria(target.acceptanceCriteria ?? []));
  if (refused.length > 0) {
    throw new AppError(
      'work_item_terms_human_only',
      'A run reports progress; the terms of a work item are set by a person',
      { fields: refused },
    );
  }
}

/** Where a run's new item goes, and the profile check it still owes. */
export interface RunPlacement {
  request: CreateWorkItemRequest;
  delegated: boolean;
  /** Asked once the item's profile is known: no looser than the run's. */
  assertProfile: (agentProfileId: string | null) => Promise<void>;
}

/**
 * Where a run's new item goes (ADR-072 addendum). A run on a work item
 * creates parts of that work: an item it names no parent for becomes a child
 * of its own, so the budget of every item above holds for it and the work is
 * not done while it is open; a parent it names has to be within its own work.
 * A chat turn has no work of its own and creates as the person it chats for
 * would. An eval attempt's run creates nothing. A person or an agent's own
 * token is placed where it asked.
 */
export async function placeForRun(
  prisma: PrismaClient,
  fromRun: string | undefined,
  input: { workspaceId: string; request: CreateWorkItemRequest; delegated?: boolean },
): Promise<RunPlacement> {
  const caller = await loadRunCaller(prisma, fromRun);
  const placed = (request: CreateWorkItemRequest, delegated: boolean): RunPlacement => ({
    request,
    delegated,
    assertProfile: async (agentProfileId) => {
      if (caller !== null) {
        await assertProfileWithinRun(prisma, caller, input.workspaceId, agentProfileId);
      }
    },
  });
  const delegated = input.delegated === true;
  if (caller === null) return placed(input.request, delegated);
  assertNotEvalReplay(caller);
  if (caller.workItemId === null) return placed(input.request, delegated);
  const parentId = input.request.parentId ?? null;
  if (parentId === null) {
    return placed({ ...input.request, parentId: caller.workItemId }, true);
  }
  await assertWithinRunWork(
    prisma,
    caller,
    { id: parentId, workspaceId: input.workspaceId },
    'own_or_below',
  );
  return placed(input.request, delegated);
}

/**
 * A run starts runs only on the parts of its own work it handed on, and only
 * under a profile no looser than its own: a run started on other work would
 * be a run under somebody else's rules. A chat turn holds no profile and
 * starts as the person it chats for would. An eval attempt's run starts
 * nothing.
 */
export async function assertRunMayStart(
  prisma: PrismaClient,
  fromRun: string | undefined,
  row: { id: string; workspaceId: string; agentProfile: { id: string } | null },
): Promise<void> {
  const caller = await loadRunCaller(prisma, fromRun);
  if (caller === null) return;
  assertNotEvalReplay(caller);
  if (caller.workItemId === null) return;
  await assertWithinRunWork(prisma, caller, row, 'below');
  await assertProfileWithinRun(prisma, caller, row.workspaceId, row.agentProfile?.id ?? null);
}

/**
 * What a run may ask. About a work item only within its own work, because a
 * question about one moves that item's status (ADR-068); and an eval
 * attempt's run asks no named person and about no work item, because its
 * attempt is over when the run is and the question would outlive it
 * (ADR-074). What it asks nobody in particular is settled with the attempt.
 */
export async function assertRunMayAsk(
  prisma: PrismaClient,
  runId: string | undefined,
  workspaceId: string,
  request: Pick<RequestAttention, 'workItemId' | 'recipientId'>,
): Promise<void> {
  const caller = await loadRunCaller(prisma, runId);
  if (caller === null) return;
  if (request.workItemId === undefined && request.recipientId == null) return;
  assertNotEvalReplay(caller);
  if (request.workItemId === undefined) return;
  const item = await prisma.workItem.findUnique({
    where: { id: request.workItemId },
    select: { id: true, workspaceId: true },
  });
  if (item === null || item.workspaceId !== workspaceId) {
    throw new AppError('attention_target_invalid', 'The work item is not in this workspace');
  }
  await assertWithinRunWork(prisma, caller, item, 'own_or_below');
}

/**
 * A run answers or withdraws only what is about its own work: settling a
 * question moves its work item's status (ADR-068). Nothing about no work
 * item is held here.
 */
export async function assertRunMaySettle(
  prisma: PrismaClient,
  runId: string | undefined,
  row: { workspaceId: string; workItem: { id: string } | null },
): Promise<void> {
  if (row.workItem === null) return;
  await assertRunMayReport(prisma, runId, { id: row.workItem.id, workspaceId: row.workspaceId });
}
