import {
  type AttentionItem,
  type AttentionKind,
  type AttentionNoteMode,
  attentionOptionSchema,
  attentionResolutionSchema,
  type AttentionStatus,
  type AttentionSubjectPage,
  callApprovalSubjectSchema,
  callApprovalValues,
  parseForeignOrigins,
} from '@exocortex/contracts';
import {
  type AttentionKind as PrismaKind,
  type AttentionNoteMode as PrismaNoteMode,
  type AttentionStatus as PrismaStatus,
  type Prisma,
  type PrismaClient,
} from '@exocortex/database';

import {
  PARTICIPANT_FROM_PRISMA,
  PRIORITY_FROM_PRISMA,
  STATUS_FROM_PRISMA,
} from '../work-items/work-item-mapper';

/**
 * Between the rows and the wire (issue #139). Total maps in both directions,
 * as for work items, so a member added on one side only is a compile error.
 */

export const KIND_TO_PRISMA: Record<AttentionKind, PrismaKind> = {
  decision: 'DECISION',
  approval: 'APPROVAL',
  review: 'REVIEW',
  blocked: 'BLOCKED',
  budget: 'BUDGET',
  run_failed: 'RUN_FAILED',
  conflict: 'CONFLICT',
  information: 'INFORMATION',
};
export const KIND_FROM_PRISMA: Record<PrismaKind, AttentionKind> = {
  DECISION: 'decision',
  APPROVAL: 'approval',
  REVIEW: 'review',
  BLOCKED: 'blocked',
  BUDGET: 'budget',
  RUN_FAILED: 'run_failed',
  CONFLICT: 'conflict',
  INFORMATION: 'information',
};

export const STATUS_FROM: Record<PrismaStatus, AttentionStatus> = {
  OPEN: 'open',
  RESOLVED: 'resolved',
  OBSOLETE: 'obsolete',
};

export const NOTE_MODE_TO_PRISMA: Record<AttentionNoteMode, PrismaNoteMode> = {
  none: 'NONE',
  optional: 'OPTIONAL',
  required: 'REQUIRED',
};
const NOTE_MODE_FROM: Record<PrismaNoteMode, AttentionNoteMode> = {
  NONE: 'none',
  OPTIONAL: 'optional',
  REQUIRED: 'required',
};

const USER_NAME = { select: { id: true, name: true } } as const;

export const ATTENTION_SELECT = {
  id: true,
  workspaceId: true,
  workspace: { select: { name: true } },
  kind: true,
  status: true,
  title: true,
  reason: true,
  urgency: true,
  recipientId: true,
  raisedByKind: true,
  raisedById: true,
  raisedBy: USER_NAME,
  agentLabel: true,
  system: true,
  workItem: { select: { id: true, title: true, status: true, foreignOrigins: true } },
  aiRun: {
    select: {
      id: true,
      conversationId: true,
      errorCode: true,
      // Who may see the item at all (issue #420): a chat's run is its
      // requester's alone (ADR-108), and so is what it asks.
      createdById: true,
      kind: true,
      workItemId: true,
      evalAttemptId: true,
    },
  },
  options: true,
  noteMode: true,
  blocking: true,
  context: true,
  action: true,
  workState: true,
  subject: true,
  workflowExecutionId: true,
  settledAt: true,
  settledByKind: true,
  settledById: true,
  settledBy: USER_NAME,
  resolution: true,
  createdAt: true,
} satisfies Prisma.AttentionItemSelect;

export type AttentionRow = Prisma.AttentionItemGetPayload<{ select: typeof ATTENTION_SELECT }>;

/** Written only through the schema; a row that does not parse was edited by hand. */
export function parseOptions(value: Prisma.JsonValue): AttentionItem['options'] {
  const parsed = attentionOptionSchema.array().safeParse(value);
  return parsed.success ? parsed.data : [];
}

function parseResolution(value: Prisma.JsonValue | null): AttentionItem['resolution'] {
  if (value === null) return null;
  const parsed = attentionResolutionSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/**
 * The refused call an approval is about (issue #427), as the reader sees it:
 * the tool, the server for an external one, every value as plain text, and
 * whether the time to answer ran out. Straight from the stored subject.
 */
function callOf(value: Prisma.JsonValue | null, now: Date = new Date()): AttentionItem['call'] {
  const parsed = callApprovalSubjectSchema.safeParse(value);
  if (!parsed.success) return null;
  const subject = parsed.data;
  return {
    tool: subject.tool,
    external:
      subject.external === null
        ? null
        : {
            serverName: subject.external.serverName,
            toolName: subject.external.toolName,
            toolTitle: subject.external.toolTitle,
          },
    values: callApprovalValues(subject.arguments),
    hash: subject.hash,
    expiresAt: subject.expiresAt,
    expired: Date.parse(subject.expiresAt) <= now.getTime(),
  };
}

/**
 * `subject` is the item's subject pages as the reader sees them, from
 * `subjectPagesFor`; an item bound to pages whose lookup the caller skipped
 * reads as bound to none.
 */
export function toAttentionItem(
  row: AttentionRow,
  subject: AttentionSubjectPage[] | null = null,
  changeset: AttentionItem['changeset'] = null,
  workflow: AttentionItem['workflow'] = null,
): AttentionItem {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    workspaceName: row.workspace.name,
    kind: KIND_FROM_PRISMA[row.kind],
    status: STATUS_FROM[row.status],
    title: row.title,
    reason: row.reason,
    urgency: PRIORITY_FROM_PRISMA[row.urgency],
    recipientId: row.recipientId,
    raisedBy: {
      kind: PARTICIPANT_FROM_PRISMA[row.raisedByKind],
      userId: row.raisedById,
      name: row.raisedBy?.name ?? null,
    },
    agentLabel: row.agentLabel,
    system: row.system,
    workItem:
      row.workItem === null
        ? null
        : {
            id: row.workItem.id,
            title: row.workItem.title,
            status: STATUS_FROM_PRISMA[row.workItem.status],
            foreignOrigins: parseForeignOrigins(row.workItem.foreignOrigins),
          },
    run: row.aiRun,
    options: parseOptions(row.options),
    noteMode: NOTE_MODE_FROM[row.noteMode],
    blocking: row.blocking,
    context: row.context,
    action: row.action,
    workState: row.workState,
    subject,
    call: callOf(row.subject),
    changeset,
    workflow:
      row.workflowExecutionId === null
        ? null
        : (workflow ?? { workflowId: null, workflowName: null, runId: null, nodeId: null }),
    settledAt: row.settledAt?.toISOString() ?? null,
    settledBy:
      row.settledByKind === null
        ? null
        : {
            kind: PARTICIPANT_FROM_PRISMA[row.settledByKind],
            userId: row.settledById,
            name: row.settledBy?.name ?? null,
          },
    resolution: parseResolution(row.resolution),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The workflow run behind each item an approval node raised (issue #163), by
 * item id. One query for the whole list; an attempt that is gone with its
 * workflow leaves the item without one.
 */
export async function workflowOriginsFor(
  prisma: PrismaClient,
  rows: readonly AttentionRow[],
): Promise<Map<string, NonNullable<AttentionItem['workflow']>>> {
  const byExecution = new Map(
    rows.flatMap((row) =>
      row.workflowExecutionId === null ? [] : [[row.workflowExecutionId, row.id] as const],
    ),
  );
  if (byExecution.size === 0) return new Map();
  const executions = await prisma.workflowNodeExecution.findMany({
    where: { id: { in: [...byExecution.keys()] } },
    select: {
      id: true,
      nodeId: true,
      run: { select: { id: true, workflowId: true, workflow: { select: { name: true } } } },
    },
  });
  return new Map(
    executions.map((execution) => [
      byExecution.get(execution.id)!,
      {
        workflowId: execution.run.workflowId,
        workflowName: execution.run.workflow.name,
        runId: execution.run.id,
        nodeId: execution.nodeId,
      },
    ]),
  );
}
