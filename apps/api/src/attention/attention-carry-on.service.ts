import { Injectable } from '@nestjs/common';

import { RealtimeService } from '../realtime/realtime.service';
import { type WorkItemActor } from '../work-items/work-item-actor';
import { WorkItemResumeService } from '../work-items/work-item-resume.service';

import { ChatQuestionAnswersService } from './chat-question-answers.service';

/** As much of a settled item as deciding whether a run goes on needs. */
export interface SettledItem {
  id: string;
  workspaceId: string;
  blocking: boolean;
  workItemId: string | null;
  aiRun: { conversationId: string | null; createdById: string } | null;
}

/**
 * What happens after an item is settled, whoever settled it (issue #140,
 * #275, #398).
 *
 * The answer is committed first; then a run that waited on it goes on. On a
 * work item that is the resume of ADR-068; in a chat (ADR-103) the answer is
 * posted into the chat as the person's next message. Both record a failure
 * instead of throwing, so the answer is never lost to the carrying on. An
 * answer in the inbox and a changeset decided from its card take this one
 * path, which is why it is a service of its own.
 */
@Injectable()
export class AttentionCarryOnService {
  constructor(
    private readonly realtime: RealtimeService,
    private readonly resume: WorkItemResumeService,
    private readonly chatAnswers: ChatQuestionAnswersService,
  ) {}

  /**
   * Only for an item a run raised: a question from an external agent is read
   * back by that agent, and one about no work and no waiting chat has no run
   * to carry on.
   */
  async afterSettled(input: {
    item: SettledItem;
    actor: WorkItemActor;
    correlationId: string;
  }): Promise<void> {
    const { item, actor, correlationId } = input;
    if (item.aiRun === null) return;
    if (item.workItemId !== null) {
      await this.resume.afterAnswer({ attentionItemId: item.id, actor, correlationId });
    } else if (
      item.blocking &&
      item.aiRun.conversationId !== null &&
      actor.userId === item.aiRun.createdById
    ) {
      // A chat's own question (issue #275): the answer carries the chat on.
      // It is posted as the person chatting, so it only ever comes from them
      // (issue #420); anybody else's answer settles the item and goes nowhere.
      await this.chatAnswers.afterAnswer({ attentionItemId: item.id, correlationId });
      // Said once more now that the answer is in the chat and its run has
      // started (or `resumeError` says why not): the first announcement went
      // out before either, and every open view of the chat, in another tab
      // or on a phone, reads itself again on this one (issue #345).
      await this.realtime.emit('attention.changed', item.workspaceId, correlationId, {
        attentionItemIds: [item.id],
        action: 'settled',
      });
    }
  }
}
