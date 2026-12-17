import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { RealtimeModule } from '../realtime/realtime.module';

import {
  AdminAccountDeletionsController,
  OwnAccountDeletionController,
} from './account-deletion.controller';
import { AccountDeletionService } from './account-deletion.service';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminAiModelsController } from './ai-models.controller';
import { AiModelsService } from './ai-models.service';
import { AiUsageService } from './ai-usage.service';
import { DecisionShadowReportService } from './decision-shadow-report.service';
import { OpsNoticesService } from './ops-notices.service';
import { StorageUsageService } from './storage-usage.service';
import { ToolRoutingController } from './tool-routing.controller';
import { ToolRoutingService } from './tool-routing.service';
import { ToolUsageReportService } from './tool-usage-report.service';

@Module({
  imports: [AiModule, AuthModule, RealtimeModule],
  controllers: [
    AdminController,
    AdminAiModelsController,
    ToolRoutingController,
    AdminAccountDeletionsController,
    OwnAccountDeletionController,
  ],
  providers: [
    AccountDeletionService,
    AdminService,
    AiModelsService,
    AiUsageService,
    OpsNoticesService,
    StorageUsageService,
    ToolRoutingService,
    ToolUsageReportService,
    DecisionShadowReportService,
  ],
})
export class AdminModule {}
