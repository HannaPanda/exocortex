import { createHash } from 'node:crypto';

import {
  attentionResolutionSchema,
  CALL_APPROVAL_LIFETIME_MS,
  callApprovalEnded,
  type CallApprovalSubject,
} from '@exocortex/contracts';

import { type AttentionDraft } from './attention';
import { type Prisma, type PrismaClient, type PrismaTransactionClient } from './client';

/**
 * The approval a refused call becomes (issue #427, ADR-141), shared by the
 * worker, which raises it for a run in a person's own chat, and the API,
 * which raises it for a run of a work item (issue #441). One builder, so the
 * subject, the hash and the key that keeps the same call open once are the
 * same whichever process raised it.
 */

/** The SHA-256 an approval of a call is bound to: the tool, a line break, the canonical arguments. */
export function callApprovalHash(tool: string, canonicalArguments: string): string {
  return createHash('sha256').update(`${tool}\n${canonicalArguments}`, 'utf8').digest('hex');
}

/** The open approvals of calls one run has, counted by their subject's kind. */
export function openCallApprovalsWhere(runId: string): Prisma.AttentionItemWhereInput {
  return { aiRunId: runId, status: 'OPEN', subject: { path: ['kind'], equals: 'call' } };
}

/** The key that keeps the same call open once per person and workspace, whichever run laid it. */
export function callApprovalDedupeKey(workspaceId: string, personId: string, hash: string): string {
  return `call:${workspaceId}:${personId}:${hash}`;
}

/** A frozen call, as the loop kept it at its refusal. */
export interface FrozenCallInput {
  tool: string;
  /** The arguments as canonical JSON, the text the hash covers and the call sends. */
  arguments: string;
  /** The call's number in the run that was refused it. */
  callNumber: number;
  external: {
    serverId: string;
    serverName: string;
    toolName: string;
    title: string | null;
    fingerprint: string;
  } | null;
}

/** The words of an approval, in the language of the person who decides. */
export type CallApprovalWords = (
  key: 'call.title' | 'call.reason' | 'call.action',
  values?: Record<string, string>,
) => string;

/**
 * The approval: addressed to the person who decides, blocking like a
 * question, two options worded by the reader's catalogue, no words. On a work
 * item it hangs on the work (`workItemId`), and the API raises it through the
 * work item's questions, so the work waits for it.
 */
export function callApprovalDraft(input: {
  workspaceId: string;
  runId: string;
  /** The person the run acts for, who raised it through the run. */
  personId: string;
  /** Who decides: the person chatting, or the work item's requester. */
  recipientId: string;
  workItemId: string | null;
  call: FrozenCallInput;
  at: Date;
  words: CallApprovalWords;
}): AttentionDraft {
  const { call, words } = input;
  const label =
    call.external === null
      ? call.tool
      : `${call.external.serverName}: ${call.external.title ?? call.external.toolName}`;
  const hash = callApprovalHash(call.tool, call.arguments);
  const subject: CallApprovalSubject = {
    kind: 'call',
    tool: call.tool,
    arguments: call.arguments,
    hash,
    call: call.callNumber,
    expiresAt: new Date(input.at.getTime() + CALL_APPROVAL_LIFETIME_MS).toISOString(),
    external:
      call.external === null
        ? null
        : {
            serverId: call.external.serverId,
            serverName: call.external.serverName.slice(0, 200),
            toolName: call.external.toolName.slice(0, 200),
            toolTitle: call.external.title?.slice(0, 200) ?? null,
            fingerprint: call.external.fingerprint,
          },
  };
  return {
    workspaceId: input.workspaceId,
    kind: 'APPROVAL',
    title: words('call.title', { tool: label }).slice(0, 300),
    reason: words('call.reason'),
    urgency: 'NORMAL',
    recipientId: input.recipientId,
    raisedByKind: 'ASSISTANT',
    raisedById: input.personId,
    agentLabel: null,
    system: false,
    workItemId: input.workItemId,
    aiRunId: input.runId,
    options: [
      { id: 'execute', label: null },
      { id: 'skip', label: null },
    ],
    // A click, never words: the decision is the button (ADR-137).
    noteMode: 'NONE',
    blocking: true,
    action: words('call.action'),
    subject: subject as unknown as Prisma.InputJsonValue,
    // The same call is open once per person and workspace, whichever chat or
    // work laid it before them: two open approvals could run it twice.
    dedupeKey: callApprovalDedupeKey(input.workspaceId, input.recipientId, hash),
  };
}

/**
 * Whether the same call was approved and has not come back yet (issue #441):
 * it is still on its way, or it ended and its chat or work has not heard of
 * it (a work item only while the assistant still holds it open, because
 * otherwise nothing will post it). Laying it before the person again then
 * could run it twice, so the run is told to wait for the outcome instead.
 * Read for the last day only, the lifetime of an approval.
 */
export async function callApprovalOnItsWay(
  client: PrismaClient | PrismaTransactionClient,
  dedupeKey: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await client.attentionItem.findMany({
    where: {
      dedupeKey,
      status: 'RESOLVED',
      settledAt: { gt: new Date(now.getTime() - CALL_APPROVAL_LIFETIME_MS) },
    },
    select: {
      blocking: true,
      resolution: true,
      workItem: { select: { closedAt: true, assigneeKind: true } },
    },
  });
  return rows.some((row) => {
    const facts = attentionResolutionSchema.safeParse(row.resolution);
    if (!facts.success || facts.data.optionId !== 'execute') return false;
    if (!callApprovalEnded(facts.data.callOutcome)) return true;
    // Ended and not yet in its chat or work. A work item's is posted only
    // while the assistant still holds the open work, so one that closed or
    // changed hands meanwhile no longer counts.
    const reachable =
      row.workItem === null ||
      (row.workItem.closedAt === null && row.workItem.assigneeKind === 'ASSISTANT');
    return (
      row.blocking &&
      reachable &&
      facts.data.resumedRunId === undefined &&
      facts.data.resumeError === undefined
    );
  });
}
