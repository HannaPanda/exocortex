import { Module } from '@nestjs/common';

import { OutboxService } from '../common/outbox.service';
import { RealtimeModule } from '../realtime/realtime.module';

import { OverviewPinsController } from './overview-pins.controller';
import { OverviewPinsService } from './overview-pins.service';
import { WorkspaceCredentialsService } from './workspace-credentials.service';
import { WorkspaceOverviewService } from './workspace-overview.service';
import { WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  imports: [RealtimeModule],
  controllers: [WorkspacesController, OverviewPinsController],
  providers: [
    WorkspacesService,
    WorkspaceOverviewService,
    OverviewPinsService,
    WorkspaceCredentialsService,
    OutboxService,
  ],
  exports: [WorkspacesService],
})
export class WorkspacesModule {}
