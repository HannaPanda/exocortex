import { Module } from '@nestjs/common';

import { AgentProfilesModule } from '../agent-profiles/agent-profiles.module';
import { AiModule } from '../ai/ai.module';
import { RealtimeModule } from '../realtime/realtime.module';

import { WorkItemAutonomyController } from './work-item-autonomy.controller';
import { WorkItemAutonomyService } from './work-item-autonomy.service';
import { WorkItemCheckpointsService } from './work-item-checkpoints.service';
import { WorkItemDelegationController } from './work-item-delegation.controller';
import { WorkItemDelegationService } from './work-item-delegation.service';
import { WorkItemQuestionsService } from './work-item-questions.service';
import { WorkItemResumeService } from './work-item-resume.service';
import { WorkItemsController } from './work-items.controller';
import { WorkItemsService } from './work-items.service';

/**
 * Delegated work (issue #138, ADR-066).
 *
 * `AiModule` for the conversation a run is started in: an attempt at a work
 * item is an ordinary chat turn with its run tagged, not a second way into
 * the queue. `AgentProfilesModule` to check the profile an item names (issue
 * #143).
 */
@Module({
  imports: [AgentProfilesModule, AiModule, RealtimeModule],
  controllers: [WorkItemsController, WorkItemDelegationController, WorkItemAutonomyController],
  providers: [
    WorkItemsService,
    WorkItemAutonomyService,
    WorkItemQuestionsService,
    WorkItemResumeService,
    WorkItemCheckpointsService,
    WorkItemDelegationService,
  ],
  exports: [WorkItemsService, WorkItemQuestionsService, WorkItemResumeService],
})
export class WorkItemsModule {}
