import { Inject, Injectable } from '@nestjs/common';

import { attentionResolutionSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { ConversationsService } from '../ai/conversations.service';
import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform.module';

import { parseOptions } from './attention-mapper';
import {
  chatAnswerContent,
  chatAnswerPrelude,
  type ChatQuestionAnswer,
} from './chat-question-answer';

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
    const ofRun = { aiRunId: run.id, workItemId: null, blocking: true };

    // A run that asked two things in one turn goes on once both are answered.
    const stillOpen = await this.prisma.attentionItem.count({
      where: { ...ofRun, status: 'OPEN' },
    });
    if (stillOpen > 0) return;

    const rows = await this.prisma.attentionItem.findMany({
      where: { ...ofRun, status: 'RESOLVED' },
      select: { id: true, title: true, options: true, resolution: true },
      orderBy: { createdAt: 'asc' },
    });
    const pending = rows.flatMap((row) => {
      const parsed = attentionResolutionSchema.safeParse(row.resolution);
      const facts = parsed.success ? parsed.data : {};
      if (facts.resumedRunId !== undefined || facts.resumeError !== undefined) return [];
      const option = parseOptions(row.options).find((entry) => entry.id === facts.optionId);
      const answer: ChatQuestionAnswer = {
        title: row.title,
        optionLabel: option?.label ?? null,
        note: facts.note ?? null,
      };
      return [{ id: row.id, answer }];
    });
    if (pending.length === 0) return;

    const answers = pending.map((entry) => entry.answer);
    let facts: { resumedRunId: string } | { resumeError: string };
    try {
      const posted = await this.conversations.postMessage({
        conversationId: run.conversationId,
        userId: run.createdById,
        correlationId: input.correlationId,
        request: { content: chatAnswerContent(answers) },
        answer: { prelude: chatAnswerPrelude(answers) },
      });
      facts = posted.run === null ? { resumeError: 'no_run' } : { resumedRunId: posted.run.id };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      facts = { resumeError: error.code };
    }
    await this.mark(
      pending.map((entry) => entry.id),
      facts,
    );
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
