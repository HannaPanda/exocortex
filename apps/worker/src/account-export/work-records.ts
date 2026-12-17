/**
 * Records of a personal data export for delegated work and the rules a
 * person set up (issue #150, stage 4; ADR-128 addendum 2026-12-17): work
 * items, attention items, proposed changes, automations, workflows, agent
 * profiles and evals.
 *
 * Every record here touches other people: a work item has a requester and an
 * assignee, a history other members wrote into, a question somebody else
 * answered. The rule is the one of `records.ts`, applied per field: what the
 * person wrote comes along; what somebody else wrote does not, and is at most
 * counted; another account appears as an id; a secret never.
 */
import { canRead, type ExportAccess, jsonColumn } from './personal-records';
import { type JsonRecord } from './records';

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;
const lower = (value: string | null): string | null => value?.toLowerCase() ?? null;

const WITHHELD = { withheld: 'no_current_access' } as const;

// ---------------------------------------------------------------------------
// Work items
// ---------------------------------------------------------------------------

export interface WorkItemEventRow {
  kind: string;
  actorId: string | null;
  note: string | null;
  createdAt: Date;
}

export interface WorkItemCheckpointRow {
  id: string;
  trigger: string;
  authorId: string | null;
  system: boolean;
  summary: string;
  state: unknown;
  provider: string | null;
  model: string | null;
  createdAt: Date;
}

export interface WorkItemRow {
  id: string;
  workspaceId: string;
  title: string;
  goal: string;
  status: string;
  statusReason: string | null;
  priority: string;
  requesterKind: string;
  requesterId: string | null;
  assigneeKind: string | null;
  assigneeId: string | null;
  acceptanceCriteria: unknown;
  result: string | null;
  budgetMicroUsd: number | null;
  dueAt: Date | null;
  writeMode: string | null;
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  events: WorkItemEventRow[];
  checkpoints: WorkItemCheckpointRow[];
  refs: { documentId: string; role: string }[];
}

/**
 * A work item the person asked for or was given (ADR-066).
 *
 * The goal and its criteria are the requester's words, the result the
 * assignee's: each comes along when the person holds that role, and all of
 * it while they can still read the workspace. The history keeps the person's
 * own entries with their notes and counts everybody else's; working states
 * (ADR-069) likewise, the person's own in full and the rest as a number.
 */
export function workItemRecord(row: WorkItemRow, userId: string, access: ExportAccess): JsonRecord {
  const readable = canRead(access, row.workspaceId);
  const asRequester = row.requesterId === userId;
  const asAssignee = row.assigneeId === userId;
  const own = <T extends { actorId?: string | null; authorId?: string | null }>(entry: T) =>
    (entry.actorId ?? entry.authorId) === userId;
  const ownEvents = row.events.filter(own);
  const ownCheckpoints = row.checkpoints.filter(own);
  const requesterText = readable || asRequester;
  const assigneeText = readable || asAssignee;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    roles: [...(asRequester ? ['requester'] : []), ...(asAssignee ? ['assignee'] : [])],
    title: requesterText ? row.title : null,
    goal: requesterText ? row.goal : null,
    acceptanceCriteria: requesterText ? jsonColumn(row.acceptanceCriteria) : null,
    result: assigneeText ? row.result : null,
    status: row.status.toLowerCase(),
    statusReason: readable ? row.statusReason : null,
    priority: row.priority.toLowerCase(),
    requester: { kind: row.requesterKind.toLowerCase(), id: row.requesterId },
    assignee:
      row.assigneeKind === null ? null : { kind: lower(row.assigneeKind), id: row.assigneeId },
    budgetMicroUsd: row.budgetMicroUsd,
    dueAt: iso(row.dueAt),
    writeMode: lower(row.writeMode),
    parentId: row.parentId,
    refs: row.refs.map((ref) => ({ documentId: ref.documentId, role: ref.role.toLowerCase() })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    closedAt: iso(row.closedAt),
    yourHistory: ownEvents.map((event) => ({
      kind: event.kind.toLowerCase(),
      note: event.note,
      createdAt: event.createdAt.toISOString(),
    })),
    otherHistoryEntries: row.events.length - ownEvents.length,
    yourCheckpoints: ownCheckpoints.map((checkpoint) => ({
      id: checkpoint.id,
      trigger: checkpoint.trigger.toLowerCase(),
      system: checkpoint.system,
      summary: checkpoint.summary,
      state: jsonColumn(checkpoint.state),
      provider: checkpoint.provider,
      model: checkpoint.model,
      createdAt: checkpoint.createdAt.toISOString(),
    })),
    otherCheckpoints: row.checkpoints.length - ownCheckpoints.length,
    ...(readable ? {} : WITHHELD),
  };
}

// ---------------------------------------------------------------------------
// Attention items
// ---------------------------------------------------------------------------

export interface AttentionItemRow {
  id: string;
  workspaceId: string;
  kind: string;
  status: string;
  title: string;
  reason: string | null;
  urgency: string;
  recipientId: string | null;
  raisedByKind: string;
  raisedById: string | null;
  system: boolean;
  workItemId: string | null;
  options: unknown;
  blocking: boolean;
  context: string | null;
  action: string | null;
  settledAt: Date | null;
  settledByKind: string | null;
  settledById: string | null;
  resolution: unknown;
  createdAt: Date;
}

/**
 * A question the person raised, was asked or answered (ADR-067, ADR-068).
 * The question's words come along when the person raised it or can still
 * read the workspace; the answer, when they gave it. Somebody else's answer
 * is named by its kind and time, never its note.
 */
export function attentionItemRecord(
  row: AttentionItemRow,
  userId: string,
  access: ExportAccess,
): JsonRecord {
  const raised = row.raisedById === userId;
  const settled = row.settledById === userId;
  const questionText = raised || canRead(access, row.workspaceId);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    roles: [
      ...(raised ? ['raised'] : []),
      ...(row.recipientId === userId ? ['recipient'] : []),
      ...(settled ? ['answered'] : []),
    ],
    kind: row.kind.toLowerCase(),
    status: row.status.toLowerCase(),
    urgency: row.urgency.toLowerCase(),
    raisedBy: { kind: row.raisedByKind.toLowerCase(), id: row.raisedById },
    system: row.system,
    blocking: row.blocking,
    workItemId: row.workItemId,
    title: questionText ? row.title : null,
    reason: questionText ? row.reason : null,
    context: questionText ? row.context : null,
    action: questionText ? row.action : null,
    options: questionText ? jsonColumn(row.options) : null,
    createdAt: row.createdAt.toISOString(),
    settledAt: iso(row.settledAt),
    settledBy:
      row.settledByKind === null ? null : { kind: lower(row.settledByKind), id: row.settledById },
    resolution: settled ? jsonColumn(row.resolution) : null,
    ...(questionText ? {} : WITHHELD),
  };
}

// ---------------------------------------------------------------------------
// Proposed changes
// ---------------------------------------------------------------------------

export interface ChangesetChangeRow {
  id: string;
  position: number;
  kind: string;
  documentId: string | null;
  title: string | null;
  request: unknown;
  message: string | null;
  status: string;
  decidedAt: Date | null;
  decidedById: string | null;
  decisionNote: string | null;
}

export interface ChangesetRow {
  id: string;
  workspaceId: string;
  title: string;
  message: string | null;
  status: string;
  proposerKind: string;
  proposedById: string | null;
  workItemId: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  closedAt: Date | null;
  changes: ChangesetChangeRow[];
}

/**
 * A proposal the person made, or one they decided on (ADR-070). A proposal
 * of theirs carries what they proposed, the request of each change; never
 * the stored diff, which quotes the page as it stood and so the workspace's
 * text. On somebody else's proposal only the person's own decisions appear.
 */
export function changesetRecord(
  row: ChangesetRow,
  userId: string,
  access: ExportAccess,
): JsonRecord {
  const proposed = row.proposedById === userId;
  const readable = canRead(access, row.workspaceId);
  const changes = proposed ? row.changes : row.changes.filter((c) => c.decidedById === userId);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    role: proposed ? 'proposer' : 'decider',
    proposer: { kind: row.proposerKind.toLowerCase(), id: row.proposedById },
    title: proposed || readable ? row.title : null,
    message: proposed ? row.message : null,
    status: row.status.toLowerCase(),
    workItemId: row.workItemId,
    createdAt: row.createdAt.toISOString(),
    submittedAt: iso(row.submittedAt),
    closedAt: iso(row.closedAt),
    changeCount: row.changes.length,
    changes: changes.map((change) => ({
      id: change.id,
      position: change.position,
      kind: change.kind.toLowerCase(),
      documentId: change.documentId,
      title: proposed || readable ? change.title : null,
      message: proposed ? change.message : null,
      request: proposed ? jsonColumn(change.request) : null,
      status: change.status.toLowerCase(),
      decidedAt: iso(change.decidedAt),
      decidedByYou: change.decidedById === userId,
      decisionNote: change.decidedById === userId ? change.decisionNote : null,
    })),
    ...(proposed || readable ? {} : WITHHELD),
  };
}

// ---------------------------------------------------------------------------
// Automations, workflows, agent profiles
// ---------------------------------------------------------------------------

export interface AutomationRuleRow {
  id: string;
  workspaceId: string;
  name: string;
  enabled: boolean;
  scope: string;
  scopeDocumentId: string | null;
  triggers: string[];
  debounceSeconds: number;
  scheduleKind: string | null;
  scheduleAt: Date | null;
  scheduleTime: string | null;
  scheduleWeekday: number | null;
  scheduleDayOfMonth: number | null;
  scheduleCron: string | null;
  scheduleTimeZone: string | null;
  nextRunAt: Date | null;
  action: string;
  webhookUrl: string | null;
  secretCiphertext: string | null;
  prompt: string | null;
  modelSlug: string | null;
  output: string;
  mailSubject: string | null;
  agentProfileId: string | null;
  startWorkItemRun: boolean;
  consecutiveFailures: number;
  disabledReason: string | null;
  disabledAt: Date | null;
  lastTriggeredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The host of a webhook: where it posts, never the address, whose path is a
 * capability for many receivers (a chat service's hook carries its token in
 * the path).
 */
function webhookHost(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).host;
  } catch {
    // Stored before validation tightened, or not an address: nothing to name.
    return null;
  }
}

/**
 * An automation the person owns (ADR-024, ADR-038). Its signing secret is
 * never part of it, only whether one exists, and a webhook is named by its
 * host.
 */
export function automationRecord(row: AutomationRuleRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    enabled: row.enabled,
    scope: row.scope.toLowerCase(),
    scopeDocumentId: row.scopeDocumentId,
    triggers: row.triggers.map((trigger) => trigger.toLowerCase()),
    debounceSeconds: row.debounceSeconds,
    schedule:
      row.scheduleKind === null
        ? null
        : {
            kind: row.scheduleKind.toLowerCase(),
            at: iso(row.scheduleAt),
            time: row.scheduleTime,
            weekday: row.scheduleWeekday,
            dayOfMonth: row.scheduleDayOfMonth,
            cron: row.scheduleCron,
            timeZone: row.scheduleTimeZone,
            nextRunAt: iso(row.nextRunAt),
          },
    action: row.action.toLowerCase(),
    webhookHost: webhookHost(row.webhookUrl),
    hasSigningSecret: row.secretCiphertext !== null,
    prompt: row.prompt,
    modelSlug: row.modelSlug,
    output: row.output.toLowerCase(),
    mailSubject: row.mailSubject,
    agentProfileId: row.agentProfileId,
    startWorkItemRun: row.startWorkItemRun,
    consecutiveFailures: row.consecutiveFailures,
    disabledReason: row.disabledReason,
    disabledAt: iso(row.disabledAt),
    lastTriggeredAt: iso(row.lastTriggeredAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface WorkflowVersionRow {
  id: string;
  version: number;
  graph: unknown;
  publishedById: string | null;
  publishedAt: Date;
  draftAuthorId: string | null;
}

export interface WorkflowRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  draftGraph: unknown;
  draftRevision: number;
  enabled: boolean;
  enabledById: string | null;
  createdById: string | null;
  draftAuthorKind: string;
  draftAuthorId: string | null;
  draftAuthoredAt: Date;
  createdAt: Date;
  updatedAt: Date;
  versions: WorkflowVersionRow[];
}

/**
 * A workflow the person created, wrote a draft or a version of, or switched
 * on (ADR-075, ADR-080). A graph comes along where the person wrote it: the
 * current draft when they are its author, a version when its graph was
 * theirs. Versions somebody else wrote are named by number.
 */
export function workflowRecord(row: WorkflowRow, userId: string, access: ExportAccess): JsonRecord {
  const readable = canRead(access, row.workspaceId);
  const created = row.createdById === userId;
  const draftIsYours = row.draftAuthorId === userId;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    roles: [
      ...(created ? ['creator'] : []),
      ...(draftIsYours ? ['draft_author'] : []),
      ...(row.enabledById === userId ? ['switched_on'] : []),
    ],
    name: created || readable ? row.name : null,
    description: created || readable ? row.description : null,
    enabled: row.enabled,
    draftRevision: row.draftRevision,
    draftAuthor: { kind: row.draftAuthorKind.toLowerCase(), id: row.draftAuthorId },
    draftAuthoredAt: row.draftAuthoredAt.toISOString(),
    draftGraph: draftIsYours ? jsonColumn(row.draftGraph) : null,
    versions: row.versions.map((version) => ({
      id: version.id,
      version: version.version,
      publishedAt: version.publishedAt.toISOString(),
      publishedByYou: version.publishedById === userId,
      writtenByYou: version.draftAuthorId === userId,
      graph: version.draftAuthorId === userId ? jsonColumn(version.graph) : null,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(created || readable ? {} : WITHHELD),
  };
}

export interface WorkflowRunRow {
  id: string;
  workflowId: string;
  workspaceId: string;
  status: string;
  origin: string;
  spentMicroUsd: number;
  errorCode: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

/** A workflow run the person started: its numbers, never its input or summary. */
export function workflowRunRecord(row: WorkflowRunRow): JsonRecord {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workspaceId: row.workspaceId,
    status: row.status.toLowerCase(),
    origin: row.origin.toLowerCase(),
    spentMicroUsd: row.spentMicroUsd,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  };
}

export interface AgentProfileRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  instructions: string | null;
  modelSlug: string | null;
  writeMode: string;
  approvalPolicy: string;
  toolDomains: unknown;
  budgetMicroUsdPerRun: number | null;
  budgetMicroUsdPerTask: number | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** An agent profile the person created (ADR-071), with the instructions they wrote. */
export function agentProfileRecord(row: AgentProfileRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    modelSlug: row.modelSlug,
    writeMode: row.writeMode.toLowerCase(),
    approvalPolicy: row.approvalPolicy.toLowerCase(),
    toolDomains: jsonColumn(row.toolDomains),
    budgetMicroUsdPerRun: row.budgetMicroUsdPerRun,
    budgetMicroUsdPerTask: row.budgetMicroUsdPerTask,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Evals
// ---------------------------------------------------------------------------

export interface EvalCaseRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  suite: string | null;
  prompt: string;
  replayMode: string;
  criteria: unknown;
  invariants: unknown;
  expectedOutcome: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An eval case the person created (ADR-074): the task and the checks they wrote, not its fixture. */
export function evalCaseRecord(row: EvalCaseRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    suite: row.suite,
    prompt: row.prompt,
    replayMode: row.replayMode.toLowerCase(),
    criteria: jsonColumn(row.criteria),
    invariants: jsonColumn(row.invariants),
    expectedOutcome: row.expectedOutcome,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface EvalReviewRow {
  id: string;
  evalRunId: string;
  workspaceId: string;
  caseId: string | null;
  reviewVerdict: string | null;
  reviewScore: number | null;
  reviewNote: string | null;
  reviewedAt: Date | null;
}

/** A review the person gave an eval attempt: their verdict and note, not the answer reviewed. */
export function evalReviewRecord(row: EvalReviewRow): JsonRecord {
  return {
    attemptId: row.id,
    evalRunId: row.evalRunId,
    workspaceId: row.workspaceId,
    caseId: row.caseId,
    verdict: lower(row.reviewVerdict),
    score: row.reviewScore,
    note: row.reviewNote,
    reviewedAt: iso(row.reviewedAt),
  };
}

export interface EvalRunRow {
  id: string;
  workspaceId: string;
  label: string | null;
  suite: string | null;
  repetitions: number;
  createdAt: Date;
}

/** An eval run the person started: what it was called and how often each case ran. */
export function evalRunRecord(row: EvalRunRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    label: row.label,
    suite: row.suite,
    repetitions: row.repetitions,
    createdAt: row.createdAt.toISOString(),
  };
}
