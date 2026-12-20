import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canManageWorkItems, WorkspaceAccessService } from '@exocortex/auth';
import {
  ATTENTION_KINDS,
  type AttentionItemResponse,
  type AttentionKind,
  type AttentionListResponse,
  type ListAttentionQuery,
  type RequestAttention,
  type ResolveAttention,
  type SystemAttentionOption,
  type WithdrawAttention,
  type WorkItemStatus,
} from '@exocortex/contracts';
import {
  attentionDedupeKeys,
  type AttentionDraft,
  type Prisma,
  type PrismaClient,
  raiseAttentionItems,
} from '@exocortex/database';

import { AppError } from '../common/app-error';
import { confinedMembershipWhere } from '../common/correlation';
import { PRISMA } from '../platform/platform.module';
import { RealtimeService } from '../realtime/realtime.service';
import { type AnswerPath, type WorkItemActor } from '../work-items/work-item-actor';
import { PARTICIPANT_TO_PRISMA, PRIORITY_TO_PRISMA } from '../work-items/work-item-mapper';
import { WorkItemQuestionsService } from '../work-items/work-item-questions.service';
import { assertRunMayAsk, assertRunMaySettle } from '../work-items/work-item-run-scope';
import { WorkItemsService } from '../work-items/work-items.service';

import { AttentionCarryOnService } from './attention-carry-on.service';
import {
  ATTENTION_SELECT,
  type AttentionRow,
  KIND_FROM_PRISMA,
  KIND_TO_PRISMA,
  NOTE_MODE_TO_PRISMA,
  parseOptions,
  toAttentionItem,
  workflowOriginsFor,
} from './attention-mapper';
import {
  assertMayList,
  mayAnswerPrivate,
  mayReadPrivate,
  notPrivateToOthers,
} from './attention-privacy';
import {
  parseSubject,
  subjectChanged,
  subjectChangesetsFor,
  subjectForRequest,
  subjectPagesFor,
} from './attention-subject';
import { isApprovalRow, settleOne, workItemRecipient } from './attention-sync';

/**
 * What needs a person (issue #139, ADR-067).
 *
 * Reading spans every workspace the caller belongs to, because the point of
 * the inbox is one place. Answering is the recipient's, or anybody's who may
 * manage work in the workspace; a system item's answer is carried out as the
 * work item change it stands for, through `WorkItemsService`, so the history
 * line, the status and the settled item are one transaction.
 */

/** What each system option does to its work item. */
const SYSTEM_EFFECTS: Record<
  SystemAttentionOption,
  { status: WorkItemStatus; reasonFromNote: boolean } | 'run'
> = {
  accept: { status: 'done', reasonFromNote: false },
  return: { status: 'working', reasonFromNote: true },
  answer: { status: 'queued', reasonFromNote: false },
  unblock: { status: 'queued', reasonFromNote: false },
  retry: 'run',
  give_up: { status: 'failed', reasonFromNote: true },
};

function isSystemOption(id: string): id is SystemAttentionOption {
  return Object.hasOwn(SYSTEM_EFFECTS, id);
}

interface RequestTarget {
  workItem: { id: string; priority: WorkItemPriorityRow } | null;
  recipientId: string | null;
  /**
   * The chat the asking run belongs to, for a question about no work item
   * (issue #275, ADR-103): it waits there, like a question on a work item
   * waits on the work.
   */
  chat: { conversationId: string } | null;
}

/** The run a service token names, as far as a question it asks needs to know. */
interface AskingRun {
  conversationId: string | null;
  createdById: string;
  evalAttemptId: string | null;
}

type WorkItemPriorityRow = NonNullable<Prisma.AttentionItemCreateManyInput['urgency']>;

/** A request's urgency, or its work item's with urgent softened to high. */
function requestUrgency(request: RequestAttention, target: RequestTarget): WorkItemPriorityRow {
  if (request.urgency !== undefined) return PRIORITY_TO_PRISMA[request.urgency];
  const inherited = target.workItem?.priority ?? 'NORMAL';
  return inherited === 'URGENT' ? 'HIGH' : inherited;
}

/** What makes a request a human checkpoint (issue #140, ADR-068). */
function checkpointColumns(
  actor: WorkItemActor,
  request: RequestAttention,
  target: RequestTarget,
  subject: Prisma.InputJsonValue | undefined,
): Pick<AttentionDraft, 'blocking' | 'context' | 'action' | 'workState' | 'subject' | 'aiRunId'> {
  return {
    // Only work or a chat can wait: a question about nothing in particular has
    // nothing to pause and nothing to carry on, and a conflict is about pages
    // rather than about the work going on. A chat's question pauses its run
    // and the answer carries the chat on (issue #275).
    blocking:
      (target.workItem !== null || target.chat !== null) &&
      request.kind !== 'conflict' &&
      (request.blocking ?? true),
    context: request.context ?? null,
    action: request.action ?? null,
    workState: request.workState ?? null,
    ...(subject === undefined ? {} : { subject }),
    // From the signed service token, never from the body: the run this
    // checkpoint pauses is the one whose tool loop asked.
    aiRunId: actor.runId ?? null,
  };
}

/** The row an explicit request becomes. */
function requestDraft(
  workspaceId: string,
  actor: WorkItemActor,
  request: RequestAttention,
  target: RequestTarget,
  subject: Prisma.InputJsonValue | undefined,
): AttentionDraft {
  const options = request.options ?? [];
  const noteMode = request.noteMode ?? (options.length === 0 ? 'required' : 'optional');
  if (options.length === 0 && noteMode === 'none') {
    throw AppError.validation('A request without options needs an answer in words');
  }
  return {
    workspaceId,
    kind: KIND_TO_PRISMA[request.kind],
    title: request.title,
    reason: request.reason ?? null,
    urgency: requestUrgency(request, target),
    recipientId: target.recipientId,
    raisedByKind: PARTICIPANT_TO_PRISMA[actor.kind],
    raisedById: actor.userId,
    agentLabel: actor.agentLabel,
    system: false,
    workItemId: target.workItem?.id ?? null,
    options,
    noteMode: NOTE_MODE_TO_PRISMA[noteMode],
    ...checkpointColumns(actor, request, target, subject),
    dedupeKey:
      request.key === undefined
        ? null
        : attentionDedupeKeys.request(workspaceId, actor.userId, request.key),
  };
}

@Injectable()
export class AttentionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    private readonly realtime: RealtimeService,
    private readonly workItems: WorkItemsService,
    private readonly questions: WorkItemQuestionsService,
    private readonly carrying: AttentionCarryOnService,
  ) {}

  private readonly answerListeners: ((attentionItemId: string) => Promise<void>)[] = [];

  async list(input: { userId: string; query: ListAttentionQuery }): Promise<AttentionListResponse> {
    const { query, userId } = input;
    // Confined credentials, and a run or a chat named (issue #420).
    await assertMayList(this.prisma, this.access, query, userId);
    const scope = await this.scopeFilter(userId, query);
    const where: Prisma.AttentionItemWhereInput = { ...scope };
    if (query.status === 'open') where.status = 'OPEN';
    else if (query.status === 'settled') where.status = { not: 'OPEN' };
    if (query.kind !== undefined && query.kind.length > 0) {
      where.kind = { in: query.kind.map((kind) => KIND_TO_PRISMA[kind]) };
    }
    if (query.conversationId !== undefined) {
      where.aiRun = { conversationId: query.conversationId };
    }
    if (query.runId !== undefined) where.aiRunId = query.runId;

    const [rows, counts] = await Promise.all([
      this.prisma.attentionItem.findMany({
        where,
        select: ATTENTION_SELECT,
        // Open first, and among open ones the urgent before the rest; a
        // settled list reads newest first.
        orderBy:
          query.status === 'open'
            ? [{ urgency: 'desc' }, { createdAt: 'asc' }]
            : [{ settledAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
        take: query.limit + 1,
      }),
      this.prisma.attentionItem.groupBy({
        by: ['kind'],
        where: { ...scope, status: 'OPEN' },
        _count: { _all: true },
      }),
    ]);

    const openCounts = Object.fromEntries(ATTENTION_KINDS.map((kind) => [kind, 0])) as Record<
      AttentionKind,
      number
    >;
    for (const entry of counts) openCounts[KIND_FROM_PRISMA[entry.kind]] = entry._count._all;
    const shown = rows.slice(0, query.limit);
    const [subjects, changesets, workflows] = await Promise.all([
      subjectPagesFor(this.prisma, shown),
      subjectChangesetsFor(this.prisma, shown),
      workflowOriginsFor(this.prisma, shown),
    ]);
    return {
      attentionItems: shown.map((row) =>
        toAttentionItem(
          row,
          subjects.get(row.id) ?? null,
          changesets.get(row.id) ?? null,
          workflows.get(row.id) ?? null,
        ),
      ),
      openCounts,
      truncated: rows.length > query.limit,
    };
  }

  async get(input: { attentionItemId: string; userId: string }): Promise<AttentionItemResponse> {
    const row = await this.loadReadable(input.attentionItemId, input.userId);
    const [subjects, changesets, workflows] = await Promise.all([
      subjectPagesFor(this.prisma, [row]),
      subjectChangesetsFor(this.prisma, [row]),
      workflowOriginsFor(this.prisma, [row]),
    ]);
    return {
      attentionItem: toAttentionItem(
        row,
        subjects.get(row.id) ?? null,
        changesets.get(row.id) ?? null,
        workflows.get(row.id) ?? null,
      ),
    };
  }

  async request(input: {
    workspaceId: string;
    actor: WorkItemActor;
    request: RequestAttention;
    correlationId: string;
  }): Promise<AttentionItemResponse> {
    const { request, actor } = input;
    const role = await this.access.requireRole(input.workspaceId, actor.userId);
    const asking =
      actor.runId === undefined ? null : await this.askingRun(actor.runId, input.workspaceId);
    await assertRunMayAsk(this.prisma, actor.runId, input.workspaceId, request);
    const target = await this.requestTarget(input.workspaceId, role, request, asking);
    const subject =
      request.subjectPages === undefined
        ? undefined
        : await subjectForRequest(this.prisma, input.workspaceId, request.subjectPages);
    const draft = requestDraft(input.workspaceId, actor, request, target, subject);

    const id =
      target.workItem === null
        ? await this.raiseUnlinked(draft, input.correlationId)
        : // The work item owns its history and its status, so it raises the item.
          await this.questions.raiseRequest({
            workItemId: target.workItem.id,
            actor,
            draft,
            correlationId: input.correlationId,
          });
    return this.get({ attentionItemId: id, userId: actor.userId });
  }

  async resolve(input: {
    attentionItemId: string;
    actor: WorkItemActor;
    /** How the answer arrived (issue #425); an approval takes a person's own presence. */
    via: AnswerPath;
    request: ResolveAttention;
    correlationId: string;
  }): Promise<AttentionItemResponse> {
    const { actor, request } = input;
    const row = await this.loadReadable(input.attentionItemId, actor.userId);
    await this.assertMayAnswer(row, actor, input.via);
    if (row.status !== 'OPEN') {
      throw new AppError('attention_item_settled', 'The item is already settled');
    }
    this.validateAnswer(row, request);

    if (await this.subjectMoved(row)) return this.settleStale(row, actor, input.correlationId);

    const resolving = {
      attentionItemId: row.id,
      optionId: request.optionId,
      note: request.note,
    };
    const workItemId = row.workItem?.id ?? null;
    // A run answers only about its own work (issue #425); what the answer
    // does to the item is held by the same rules as the run's own call.
    await assertRunMaySettle(this.prisma, actor.runId, row);

    if (row.system && workItemId !== null && request.optionId !== undefined) {
      const effect = isSystemOption(request.optionId) ? SYSTEM_EFFECTS[request.optionId] : null;
      if (effect === 'run') {
        await this.workItems.startRun({
          workItemId,
          actor,
          request: {},
          correlationId: input.correlationId,
          resolving,
          fromRun: actor.runId,
        });
      } else if (effect !== null) {
        await this.workItems.update({
          workItemId,
          actor,
          request: {
            status: effect.status,
            statusReason: effect.reasonFromNote ? (request.note?.slice(0, 1_000) ?? null) : null,
          },
          correlationId: input.correlationId,
          resolving,
          fromRun: actor.runId,
        });
      }
    } else if (workItemId !== null) {
      await this.questions.settleRequest({
        workItemId,
        attentionItemId: row.id,
        kind: row.kind,
        status: 'RESOLVED',
        actor,
        optionId: request.optionId,
        note: request.note,
        reason: undefined,
        blocking: row.blocking,
        correlationId: input.correlationId,
      });
    } else {
      const settled = await settleOne(this.prisma, {
        attentionItemId: row.id,
        status: 'RESOLVED',
        actor,
        resolution: {
          ...(request.optionId === undefined ? {} : { optionId: request.optionId }),
          ...(request.note === undefined ? {} : { note: request.note }),
        },
      });
      if (!settled) throw new AppError('attention_item_settled', 'The item is already settled');
      await this.announce(row.workspaceId, [row.id], 'settled', input.correlationId);
    }
    await this.carryOn(row, actor, input.correlationId);
    if (row.workflowExecutionId !== null) await this.tellListeners(row.id);
    return this.get({ attentionItemId: row.id, userId: actor.userId });
  }

  /**
   * Who hears about an answer to an item a workflow raised (issue #163): the
   * workflow wake, which queues the waiting node's resume. Called after the
   * answer is committed; a listener that fails is logged by nobody here and
   * caught by the workflow sweep, because the answer itself must not fail
   * for it.
   */
  onWorkflowAnswer(listener: (attentionItemId: string) => Promise<void>): void {
    this.answerListeners.push(listener);
  }

  private async tellListeners(attentionItemId: string): Promise<void> {
    for (const listener of this.answerListeners) {
      await listener(attentionItemId).catch(() => undefined);
    }
  }

  /** The answer is in; if it paused a run, the run goes on (issue #140). */
  private async carryOn(row: AttentionRow, actor: WorkItemActor, correlationId: string) {
    await this.carrying.afterSettled({
      item: { ...row, workItemId: row.workItem?.id ?? null },
      actor,
      correlationId,
    });
  }

  /**
   * An approval answered after what it was bound to moved approves nothing
   * (issue #140): the person saw a state that no longer exists. The item is
   * settled as obsolete rather than refused, so the asker hears about it and
   * can ask again about the page as it is now.
   *
   * An approval of a changeset is that changeset's decision (issue #398):
   * answering it without applying or rejecting would settle the question and
   * leave the proposal lying open, so that is refused. Deciding the last
   * change settles it.
   */
  private async subjectMoved(row: AttentionRow): Promise<boolean> {
    const subject = parseSubject(row.subject);
    if (subject === null) return false;
    if (await subjectChanged(this.prisma, row.workspaceId, subject)) return true;
    if (subject.kind === 'changeset' && (await this.changesetOpen(subject.changesetId))) {
      throw new AppError(
        'attention_changeset_undecided',
        'Decide the changeset (apply or reject); that settles this item',
        { changesetId: subject.changesetId },
      );
    }
    return false;
  }

  /** Whether a changeset an approval is about still has changes to decide. */
  private async changesetOpen(changesetId: string): Promise<boolean> {
    const changeset = await this.prisma.changeset.findUnique({
      where: { id: changesetId },
      select: { closedAt: true },
    });
    return changeset !== null && changeset.closedAt === null;
  }

  /**
   * The asker takes the question back: it is obsolete, not answered. A
   * system item cannot be withdrawn, because its work item's state is what
   * raised it; changing that state is the way to end it.
   */
  async withdraw(input: {
    attentionItemId: string;
    actor: WorkItemActor;
    request: WithdrawAttention;
    correlationId: string;
  }): Promise<AttentionItemResponse> {
    const { actor } = input;
    const row = await this.loadReadable(input.attentionItemId, actor.userId);
    await assertRunMaySettle(this.prisma, actor.runId, row);
    if (row.system) {
      throw AppError.forbidden(
        'A system item ends when what raised it moves on: its work item, or its workflow run',
      );
    }
    const role = await this.access.requireRole(row.workspaceId, actor.userId);
    const isAdmin = role === 'OWNER' || role === 'ADMIN';
    if (!isAdmin && row.raisedById !== actor.userId) {
      throw AppError.forbidden('Only the asker or a workspace admin may withdraw a request');
    }
    if (row.status !== 'OPEN') {
      throw new AppError('attention_item_settled', 'The item is already settled');
    }

    const workItemId = row.workItem?.id ?? null;
    if (workItemId === null) {
      const settled = await settleOne(this.prisma, {
        attentionItemId: row.id,
        status: 'OBSOLETE',
        actor,
        resolution: {
          reason: 'withdrawn',
          ...(input.request.reason === undefined ? {} : { note: input.request.reason }),
        },
      });
      if (!settled) throw new AppError('attention_item_settled', 'The item is already settled');
      await this.announce(row.workspaceId, [row.id], 'settled', input.correlationId);
    } else {
      await this.questions.settleRequest({
        workItemId,
        attentionItemId: row.id,
        kind: row.kind,
        status: 'OBSOLETE',
        actor,
        optionId: undefined,
        note: undefined,
        reason: input.request.reason,
        blocking: row.blocking,
        correlationId: input.correlationId,
      });
    }
    return this.get({ attentionItemId: row.id, userId: actor.userId });
  }

  /** The approval went stale before it was answered: obsolete, never approved. */
  private async settleStale(
    row: AttentionRow,
    actor: WorkItemActor,
    correlationId: string,
  ): Promise<AttentionItemResponse> {
    const workItemId = row.workItem?.id ?? null;
    if (workItemId === null) {
      const settled = await settleOne(this.prisma, {
        attentionItemId: row.id,
        status: 'OBSOLETE',
        actor,
        resolution: { reason: 'subject_changed' },
      });
      if (!settled) throw new AppError('attention_item_settled', 'The item is already settled');
      await this.announce(row.workspaceId, [row.id], 'settled', correlationId);
    } else {
      await this.questions.settleRequest({
        workItemId,
        attentionItemId: row.id,
        kind: row.kind,
        status: 'OBSOLETE',
        actor,
        optionId: undefined,
        note: undefined,
        reason: undefined,
        obsoleteReason: 'subject_changed',
        blocking: row.blocking,
        correlationId,
      });
      // The run hears that its approval went stale, and asks again or not.
      await this.carryOn(row, actor, correlationId);
    }
    return this.get({ attentionItemId: row.id, userId: actor.userId });
  }

  /**
   * The run a service token names, which belongs to this workspace. The claim
   * is signed, so this cannot be forged; it catches a run from one workspace
   * asking about another, which would resume in a conversation nobody here
   * can read.
   */
  private async askingRun(runId: string, workspaceId: string): Promise<AskingRun> {
    const run = await this.prisma.aiRun.findUnique({
      where: { id: runId },
      select: { workspaceId: true, conversationId: true, createdById: true, evalAttemptId: true },
    });
    if (run === null || run.workspaceId !== workspaceId) {
      throw new AppError('attention_target_invalid', 'The asking run belongs to another workspace');
    }
    return run;
  }

  /** The work item a request is about, and whose inbox it lands in. */
  private async requestTarget(
    workspaceId: string,
    role: Awaited<ReturnType<WorkspaceAccessService['requireRole']>>,
    request: RequestAttention,
    asking: AskingRun | null,
  ): Promise<RequestTarget> {
    let recipientId = request.recipientId;
    let workItem: RequestTarget['workItem'] = null;
    let chat: RequestTarget['chat'] = null;
    if (request.workItemId === undefined) {
      // A run of a chat asks the person it is chatting with (issue #275). An
      // eval's replay asks nobody to carry it on: its attempt is over when the
      // run is.
      if (asking?.conversationId != null && asking.evalAttemptId === null) {
        recipientId ??= asking.createdById;
        // Only a question put to the person chatting waits in the chat: its
        // answer is posted there as theirs (issue #420). One put to somebody
        // else stands on its own and carries nothing on.
        if (recipientId === asking.createdById) chat = { conversationId: asking.conversationId };
      }
      // A question about no work in particular needs the standing of somebody
      // who may hand work out; one about a work item is checked by the item,
      // and one a chat asks the person chatting is that person's own.
      if (chat === null || recipientId !== asking?.createdById) {
        assertPolicy(canManageWorkItems(role));
      }
    } else {
      const found = await this.prisma.workItem.findUnique({
        where: { id: request.workItemId },
        select: {
          id: true,
          workspaceId: true,
          title: true,
          priority: true,
          requesterKind: true,
          requesterId: true,
        },
      });
      if (found === null || found.workspaceId !== workspaceId) {
        throw new AppError('attention_target_invalid', 'The work item is not in this workspace');
      }
      workItem = found;
      recipientId ??= workItemRecipient(found) ?? null;
    }
    if (recipientId !== undefined && recipientId !== null) {
      await this.assertMember(workspaceId, recipientId);
    }
    return { workItem, recipientId: recipientId ?? null, chat };
  }

  /** A request about no work item: raised on its own, idempotent by its key. */
  private async raiseUnlinked(draft: AttentionDraft, correlationId: string): Promise<string> {
    const [created] = await raiseAttentionItems(this.prisma, [draft]);
    if (created !== undefined) {
      await this.announce(draft.workspaceId, [created], 'raised', correlationId);
      return created;
    }
    const open = await this.prisma.attentionItem.findFirst({
      where: { dedupeKey: draft.dedupeKey ?? null, status: 'OPEN' },
      select: { id: true },
    });
    if (open === null) throw AppError.conflict('The request could not be raised');
    return open.id;
  }

  /**
   * Which rows a caller's list may contain.
   *
   * Only workspaces the caller is a member of; `for_me` narrows to items
   * addressed to them, plus the unaddressed ones where they may manage work.
   */
  private async scopeFilter(
    userId: string,
    query: ListAttentionQuery,
  ): Promise<Prisma.AttentionItemWhereInput> {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: {
        userId,
        ...(query.workspaceId === undefined ? {} : { workspaceId: query.workspaceId }),
        ...confinedMembershipWhere(),
      },
      select: { workspaceId: true, role: true },
    });
    const readable = memberships.map((entry) => entry.workspaceId);
    const managing = memberships
      .filter((entry) => canManageWorkItems(entry.role).allowed)
      .map((entry) => entry.workspaceId);

    // What a chat's run asked is the chat's (issue #420, ADR-108).
    const where: Prisma.AttentionItemWhereInput = {
      workspaceId: { in: readable },
      ...notPrivateToOthers(userId),
    };
    if (query.workItemId !== undefined) where.workItemId = query.workItemId;
    if (query.scope === 'for_me') {
      where.OR = [{ recipientId: userId }, { recipientId: null, workspaceId: { in: managing } }];
    } else if (query.scope === 'raised_by_me') {
      where.raisedById = userId;
    }
    return where;
  }

  private async loadReadable(attentionItemId: string, userId: string): Promise<AttentionRow> {
    const row = await this.prisma.attentionItem.findUnique({
      where: { id: attentionItemId },
      select: ATTENTION_SELECT,
    });
    // One answer for "gone" and "not yours", so an id says nothing on its own.
    if (row === null) throw AppError.notFound('Attention item');
    const role = await this.access.findRole(row.workspaceId, userId);
    if (role === null) throw AppError.notFound('Attention item');
    if (!mayReadPrivate(row, userId)) throw AppError.notFound('Attention item');
    return row;
  }

  private async assertMayAnswer(
    row: AttentionRow,
    actor: WorkItemActor,
    via: AnswerPath,
  ): Promise<void> {
    // An approval is a person's decision (issue #163 for a workflow's, issue
    // #211 for every other): an agent or a run of the built-in AI answering
    // it would make the gate a formality, whoever's account it acts for and
    // whatever the person typed in a chat. The account is the same; how the
    // request arrived is not. Since issue #425 that means the person's own
    // presence: a cookie session at the browser, or a messenger approval
    // button made for them alone (ADR-137). A bearer token is refused even
    // without an agent session, because an agent holding the person's token
    // would simply announce none. Refused before anything is read further or
    // changed, settled items and stale subjects included.
    const present = via === 'browser' || via === 'approval_button';
    if (isApprovalRow(row) && (actor.kind !== 'human' || !present)) {
      throw new AppError(
        'attention_human_only',
        'Only a person answers an approval, at the browser or with a messenger approval button',
      );
    }
    // A chat's item is its recipient's to answer, and nobody stands in for
    // them, whatever their role (issue #420). Whoever gets this far may read
    // it (`loadReadable`), so a refusal here says no rather than "gone".
    const privateAnswer = mayAnswerPrivate(row, actor.userId);
    if (privateAnswer === false) {
      throw AppError.forbidden('Only the person this was put to answers it');
    }
    if (privateAnswer === true) return;
    if (row.recipientId === actor.userId) return;
    const role = await this.access.requireRole(row.workspaceId, actor.userId);
    assertPolicy(canManageWorkItems(role));
  }

  private validateAnswer(row: AttentionRow, request: ResolveAttention): void {
    const options = parseOptions(row.options);
    // The free answer beside the offered choices (issue #275): words instead
    // of an option, on an item an agent raised that takes words at all. A
    // system item's options are effects, so one of them is always chosen.
    const freeAnswer =
      request.optionId === undefined &&
      request.note !== undefined &&
      !row.system &&
      row.noteMode !== 'NONE';
    if (options.length > 0 && !freeAnswer) {
      if (request.optionId === undefined || !options.some((o) => o.id === request.optionId)) {
        throw new AppError('attention_option_invalid', 'Choose one of the offered options');
      }
    } else if (request.optionId !== undefined) {
      throw new AppError('attention_option_invalid', 'This item offers no options');
    }
    if (row.noteMode === 'REQUIRED' && request.note === undefined) {
      throw new AppError('attention_note_required', 'This item needs an answer in words');
    }
    if (row.noteMode === 'NONE' && request.note !== undefined) {
      throw AppError.validation('This item takes no note');
    }
  }

  private async assertMember(workspaceId: string, userId: string): Promise<void> {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { user: { select: { disabledAt: true } } },
    });
    if (member === null || member.user.disabledAt !== null) {
      throw new AppError('attention_target_invalid', 'The recipient is not a member here');
    }
  }

  private async announce(
    workspaceId: string,
    ids: string[],
    action: 'raised' | 'settled',
    correlationId: string,
  ): Promise<void> {
    await this.realtime.emit('attention.changed', workspaceId, correlationId, {
      attentionItemIds: ids,
      action,
    });
  }
}
