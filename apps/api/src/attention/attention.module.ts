import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { WorkItemsModule } from '../work-items/work-items.module';

import { AttentionController } from './attention.controller';
import { AttentionService } from './attention.service';
import { AttentionCarryOnService } from './attention-carry-on.service';
import { CallApprovalRequestsController } from './call-approval-requests.controller';
import { CallApprovalRequestsService } from './call-approval-requests.service';
import { CallApprovalsService } from './call-approvals.service';
import { ChatQuestionAnswersService } from './chat-question-answers.service';

/**
 * What needs a person (issue #139, ADR-067).
 *
 * `WorkItemsModule`, because answering a question about a piece of work is a
 * change to that work, made in its transaction and written into its history.
 * `AiModule` for the chat a chat's own question carries on (issue #275).
 */
@Module({
  imports: [AiModule, RealtimeModule, WorkItemsModule],
  controllers: [AttentionController, CallApprovalRequestsController],
  providers: [
    AttentionService,
    AttentionCarryOnService,
    CallApprovalRequestsService,
    CallApprovalsService,
    ChatQuestionAnswersService,
  ],
  // The workflow wake listens for answers to the approvals workflows ask (issue #163);
  // a changeset decided from its card carries its run on the same way (issue #398).
  exports: [AttentionService, AttentionCarryOnService],
})
export class AttentionModule {}
