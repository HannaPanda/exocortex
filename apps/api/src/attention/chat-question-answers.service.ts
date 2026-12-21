import { Inject, Injectable } from '@nestjs/common';

import {
  attentionResolutionSchema,
  callApprovalEnded,
  type UntrustedOrigin,
  untrustedOriginSchema,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { ConversationsService } from '../ai/conversations.service';
import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform.module';

import { parseOptions } from './attention-mapper';
import { parseSubject } from './attention-subject';
import { withCarryOnLock } from './carry-on-lock';
import {
  chatAnswerContent,
  chatAnswerPrelude,
  type ChatCarryOn,
  type ChatDecisionOutcome,
  chatDecisionOutcome,
} from './chat-question-answer';

type DecisionWords = (outcome: ChatDecisionOutcome | 'callExecute' | 'callSkip') => string;

/** One settled item's answer, and what an approved call answered when it ran (issue #427). */
interface PendingAnswer {
  id: string;
  answer: ChatCarryOn;
  result: { content: string; untrustedOrigin: UntrustedOrigin | null } | null;
}

/** The raw resolution, for the call's answer the schema keeps out of every reader's view. */
function callResultOf(
  resolution: unknown,
): { text: string; untrustedOrigin: UntrustedOrigin | null } | null {
  if (resolution === null || typeof resolution !== 'object') return null;
  const { callResult, callResultOrigin } = resolution as Record<string, unknown>;
  if (typeof callResult !== 'string' || callResult.length === 0) return null;
  const origin = untrustedOriginSchema.safeParse(callResultOrigin);
  return { text: callResult, untrustedOrigin: origin.success ? origin.data : null };
}

/**
 * A refused call the person decided on (issue #427): the decision in their
 * words, the outcome in the system line, and the call's answer as a message
 * of its own, as foreign as it was when the tool returned it.
 */
function callCarryOn(
  row: { id: string; title: string; resolution: unknown },
  tool: string,
  facts: {
    optionId?: string;
    callOutcome?: AttentionResolutionOutcome;
    callCode?: string;
    callLate?: boolean;
  },
  words: DecisionWords,
): PendingAnswer {
  const run = facts.optionId === 'execute';
  const result = run ? callResultOf(row.resolution) : null;
  return {
    id: row.id,
    answer: {
      kind: 'call',
      title: row.title,
      tool,
      decision: words(run ? 'callExecute' : 'callSkip'),
      outcome: run ? (facts.callOutcome ?? 'running') : null,
      code: facts.callCode ?? null,
      late: facts.callLate === true,
    },
    result:
      result === null
        ? null
        : {
            content: `Antwort des freigegebenen Aufrufs ${tool}:\n${result.text}`,
            untrustedOrigin: result.untrustedOrigin,
          },
  };
}

type AttentionResolutionOutcome = NonNullable<
  ReturnType<typeof attentionResolutionSchema.parse>['callOutcome']
>;

/**
 * Carrying a chat on with the answer its run asked for (issue #275, ADR-103).
 *
 * A run of a chat that asks the person something about no work item ends
 * after its turn, the way a checkpoint on a work item does (ADR-068), and the
 * question waits as a card in that chat. Once the last question the run
 * asked is answered, the answers are posted into the chat as the person's own
 * next message, under a system line naming the questions, which starts the
 * next run with everything before still in context.
 *
 * A proposal the run handed in waits the same way (issue #400): its approval
 * is one more blocking item of the run, settled when its last change is
 * decided, and its decision is posted with the answers once nothing the run
 * raised is open any more. Several proposals in one run go on with the last
 * decision.
 *
 * An approved call goes on the same way once it has ended (issue #441): while
 * one of the run's calls is still on its way, nothing is posted, and the end
 * of the call carries the chat on, from the bus or the sweep, with a note when
 * it came after the wait. Whoever gets there first posts, under one lock per
 * run, so nothing is posted twice.
 *
 * The answer is committed before this runs. A post that cannot happen (the
 * conversation is busy or gone) is recorded on the items as `resumeError`
 * rather than thrown, and the answer stays on record; a post that did happen
 * is recorded as `resumedRunId`, so it never happens twice.
 */
@Injectable()
export class ChatQuestionAnswersService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly conversations: ConversationsService,
  ) {}

  async afterAnswer(input: { attentionItemId: string; correlationId: string }): Promise<void> {
    const answered = await this.prisma.attentionItem.findUnique({
      where: { id: input.attentionItemId },
      select: {
        workItemId: true,
        blocking: true,
        aiRun: { select: { id: true, conversationId: true, createdById: true } },
      },
    });
    const run = answered?.aiRun ?? null;
    if (answered == null || answered.workItemId !== null || !answered.blocking) return;
    if (run?.conversationId == null) return;
    const conversationId = run.conversationId;
    await withCarryOnLock(this.prisma, `run:${run.id}`, () =>
      this.postAnswers({ ...run, conversationId }, input.correlationId),
    );
  }

  private async postAnswers(
    run: { id: string; conversationId: string; createdById: string },
    correlationId: string,
  ): Promise<void> {
    const ofRun = { aiRunId: run.id, workItemId: null, blocking: true };

    // A run that asked two things in one turn goes on once both are answered.
    const stillOpen = await this.prisma.attentionItem.count({
      where: { ...ofRun, status: 'OPEN' },
    });
    if (stillOpen > 0) return;

    const pending = await this.notYetPosted(run.id, run.createdById);
    if (pending.length === 0) return;
    // An approved call still on its way holds them all (issue #441): its end
    // carries the chat on, with everything else the run was answered.
    if (
      pending.some(
        (entry) =>
          entry.answer.kind === 'call' &&
          entry.answer.outcome !== null &&
          !callApprovalEnded(entry.answer.outcome),
      )
    ) {
      return;
    }

    const answers = pending.map((entry) => entry.answer);
    const results = pending.flatMap((entry) => (entry.result === null ? [] : [entry.result]));
    let facts: { resumedRunId: string } | { resumeError: string };
    try {
      const posted = await this.conversations.postMessage({
        conversationId: run.conversationId,
        userId: run.createdById,
        correlationId,
        request: { content: chatAnswerContent(answers) },
        answer: { prelude: chatAnswerPrelude(answers), results },
      });
      facts = posted.run === null ? { resumeError: 'no_run' } : { resumedRunId: posted.run.id };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // A run the person started meanwhile holds the chat (issue #441): an
      // approved call's outcome waits for it and goes in afterwards, by the
      // sweep, rather than being lost to the card alone.
      const ranCall = answers.some((a) => a.kind === 'call' && a.outcome !== null);
      if (error.code === 'ai_conversation_locked' && ranCall) {
        return;
      }
      facts = { resumeError: error.code };
    }
    await this.mark(
      pending.map((entry) => entry.id),
      facts,
    );
  }

  /**
   * The settled items of a run whose answer has not gone into the chat yet,
   * in the order they were raised: a question's answer, or a proposal's
   * decision (issue #400).
   */
  private async notYetPosted(runId: string, personId: string): Promise<PendingAnswer[]> {
    const rows = await this.prisma.attentionItem.findMany({
      where: { aiRunId: runId, workItemId: null, blocking: true, status: 'RESOLVED' },
      select: { id: true, title: true, options: true, resolution: true, subject: true },
      orderBy: { createdAt: 'asc' },
    });
    const words = await this.decisionWords(personId);
    const pending: PendingAnswer[] = [];
    for (const row of rows) {
      const parsed = attentionResolutionSchema.safeParse(row.resolution);
      const facts = parsed.success ? parsed.data : {};
      if (facts.resumedRunId !== undefined || facts.resumeError !== undefined) continue;
      const subject = parseSubject(row.subject);
      if (subject?.kind === 'changeset') {
        const decided = await this.decision(row.title, subject.changesetId, words);
        if (decided !== null) pending.push({ id: row.id, answer: decided, result: null });
        continue;
      }
      if (subject?.kind === 'call') {
        pending.push(callCarryOn(row, subject.tool, facts, words));
        continue;
      }
      const option = parseOptions(row.options).find((entry) => entry.id === facts.optionId);
      pending.push({
        id: row.id,
        answer: {
          kind: 'question',
          title: row.title,
          optionLabel: option?.label ?? null,
          note: facts.note ?? null,
        },
        result: null,
      });
    }
    return pending;
  }

  /**
   * What became of a proposal's changes, as the person's decision. The
   * agent's account in the item's resolution (`decisionNote`) names tool ids
   * and is written for a run on a work item; in the chat the person speaks,
   * so the words come from the person's catalogue and the counts go into the
   * system line.
   */
  private async decision(
    title: string,
    changesetId: string,
    words: DecisionWords,
  ): Promise<ChatCarryOn | null> {
    const changeset = await this.prisma.changeset.findUnique({
      where: { id: changesetId },
      select: { changes: { select: { status: true, decisionNote: true } } },
    });
    if (changeset === null) return null;
    const count = (status: string) =>
      changeset.changes.filter((change) => change.status === status).length;
    const counts = {
      applied: count('APPLIED'),
      rejected: count('REJECTED'),
      stale: count('STALE'),
    };
    const notes = [
      ...new Set(
        changeset.changes
          .map((change) => change.decisionNote?.trim() ?? '')
          .filter((note) => note.length > 0),
      ),
    ];
    return {
      kind: 'proposal',
      title,
      ...counts,
      decision: words(chatDecisionOutcome(counts)),
      notes,
    };
  }

  /** The decision's words in the language of the person whose chat it is (ADR-062). */
  private async decisionWords(userId: string): Promise<DecisionWords> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    const t = serverTranslator(resolveLocale({ preference: user?.locale ?? null }), 'attention');
    return (outcome) => t(`chatDecision.${outcome}`);
  }

  /** Adds the outcome to each answered item's resolution, keeping the answer. */
  private async mark(
    ids: readonly string[],
    facts: { resumedRunId: string } | { resumeError: string },
  ): Promise<void> {
    const rows = await this.prisma.attentionItem.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, resolution: true },
    });
    for (const row of rows) {
      const current =
        row.resolution !== null &&
        typeof row.resolution === 'object' &&
        !Array.isArray(row.resolution)
          ? row.resolution
          : {};
      await this.prisma.attentionItem.update({
        where: { id: row.id },
        data: { resolution: { ...current, ...facts } },
      });
    }
  }
}
