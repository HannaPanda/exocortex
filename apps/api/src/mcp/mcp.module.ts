import { Module } from '@nestjs/common';

import { ToolUsageModule } from '../tool-usage/tool-usage.module';

import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { McpStreamsService } from './mcp-streams.service';

@Module({
  imports: [ToolUsageModule],
  controllers: [McpController],
  providers: [McpService, McpStreamsService],
})
export class McpModule {}
