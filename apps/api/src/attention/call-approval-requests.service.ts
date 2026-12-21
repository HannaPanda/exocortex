import { Inject, Injectable } from '@nestjs/common';

import {
  type CallApprovalRaiseRequest,
  type CallApprovalRaiseResponse,
  canonicalJson,
  MAX_OPEN_CALL_APPROVALS_PER_RUN,
} from '@exocortex/contracts';
import {
  callApprovalDedupeKey,
  callApprovalDraft,
  callApprovalHash,
  callApprovalOnItsWay,
  openCallApprovalsWhere,
  type PrismaClient,
} from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform.module';
import { WorkItemQuestionsService } from '../work-items/work-item-questions.service';

const UNAVAILABLE: CallApprovalRaiseResponse = { outcome: 'unavailable', attentionItemId: null };

/** Thrown by the guard to raise nothing: the run has the most open approvals of calls. */
class CallApprovalLimitReached extends Error {}

/**
 * A refused call a run of a work item lays before the person (issue #441,
 * ADR-141 addendum).
 *
 * In a chat the worker raises the approval itself. On a work item it may not:
 * a question the work waits on is the `waiting_for_human` state and is raised
 * in the work item's transaction, with its history and its working state
 * (ADR-067, ADR-069), and that is the API's. So the worker's loop hands the
 * frozen call here, on a route only its `call-approval` token reaches, with
 * the run's id signed into it.
 *
 * Who decides is read from the work item, never from the request: its
 * requester, and only when that is the person the run acts for. The call runs
 * in that person's name, so nobody decides about somebody else's; a work item
 * an agent asked for, or whose runs act for another person, has nobody to lay
 * the call before, and the run names its other ways out. An eval replay never
 * lays a call before anybody (ADR-074).
 */
@Injectable()
export class CallApprovalRequestsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly questions: WorkItemQuestionsService,
  ) {}

  async raise(input: {
    runId: string;
    /** The person the token names: the run's. */
    userId: string;
    request: CallApprovalRaiseRequest;
    correlationId: string;
  }): Promise<CallApprovalRaiseResponse> {
    const { request } = input;
    const decider = await this.decider(input.runId, input.userId);
    if (decider === null) return UNAVAILABLE;
    const { run, person } = decider;
    assertCanonical(request.arguments);

    // The same call already waits: here, or somewhere this work does not hear from.
    const dedupeKey = callApprovalDedupeKey(
      run.workspaceId,
      run.createdById,
      callApprovalHash(request.tool, request.arguments),
    );
    const open = await this.prisma.attentionItem.findFirst({
      where: { dedupeKey, status: 'OPEN' },
      select: { id: true, blocking: true, workItemId: true },
    });
    if (open !== null) {
      return {
        outcome:
          open.blocking && open.workItemId === run.workItemId ? 'open_here' : 'open_elsewhere',
        attentionItemId: open.id,
      };
    }
    // Approved already and not back yet: a second approval could run it twice.
    if (await callApprovalOnItsWay(this.prisma, dedupeKey)) {
      return { outcome: 'on_its_way', attentionItemId: null };
    }

    const t = serverTranslator(resolveLocale({ preference: person.locale }), 'attention');
    const draft = callApprovalDraft({
      workspaceId: run.workspaceId,
      runId: run.id,
      personId: run.createdById,
      recipientId: run.createdById,
      workItemId: run.workItemId,
      call: {
        tool: request.tool,
        arguments: request.arguments,
        callNumber: request.call,
        external:
          request.external === null
            ? null
            : {
                serverId: request.external.serverId,
                serverName: request.external.serverName,
                toolName: request.external.toolName,
                title: request.external.toolTitle,
                fingerprint: request.external.fingerprint,
              },
      },
      at: new Date(),
      words: (key, values) => t(key, values),
    });
    try {
      const id = await this.questions.raiseRequest({
        workItemId: run.workItemId,
        actor: { kind: 'assistant', userId: run.createdById, agentLabel: null, runId: run.id },
        draft,
        correlationId: input.correlationId,
        // Counted and raised under one lock per run, so calls of the same
        // turn cannot pass the limit side by side.
        guard: async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`call-approvals:${run.id}`}))`;
          const count = await tx.attentionItem.count({ where: openCallApprovalsWhere(run.id) });
          if (count >= MAX_OPEN_CALL_APPROVALS_PER_RUN) {
            throw new CallApprovalLimitReached();
          }
        },
      });
      return { outcome: 'raised', attentionItemId: id };
    } catch (error) {
      if (error instanceof CallApprovalLimitReached) {
        return { outcome: 'limit', attentionItemId: null };
      }
      if (error instanceof AppError && error.code === 'work_item_closed') return UNAVAILABLE;
      throw error;
    }
  }

  /**
   * The running run of a work item the token's person acts in, and that
   * person, when they asked for the work and may still sign in; null when
   * nobody here can decide about the call.
   */
  private async decider(runId: string, userId: string) {
    const run = await this.prisma.aiRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        workspaceId: true,
        createdById: true,
        workItemId: true,
        evalAttemptId: true,
        status: true,
      },
    });
    if (
      run?.workItemId == null ||
      run.createdById !== userId ||
      run.evalAttemptId !== null ||
      run.status !== 'RUNNING'
    ) {
      return null;
    }
    const work = await this.prisma.workItem.findUnique({
      where: { id: run.workItemId },
      select: { requesterKind: true, requesterId: true, closedAt: true },
    });
    if (
      work === null ||
      work.closedAt !== null ||
      work.requesterKind === 'AGENT' ||
      work.requesterId !== run.createdById
    ) {
      return null;
    }
    // A person who can no longer sign in can no longer decide, as
    // `SessionGuard` holds every other service token to it.
    const person = await this.prisma.user.findUnique({
      where: { id: run.createdById },
      select: { locale: true, disabledAt: true },
    });
    if (person === null || person.disabledAt !== null) return null;
    return { run: { ...run, workItemId: run.workItemId }, person };
  }
}

/** Only what the hash will cover: one JSON object, in its own canonical form. */
function assertCanonical(argumentsJson: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson) as unknown;
  } catch {
    parsed = null;
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    canonicalJson(parsed) !== argumentsJson
  ) {
    throw AppError.validation('The arguments are not one object in canonical JSON');
  }
}
