import { Module } from '@nestjs/common';

import { ToolUsageModule } from '../tool-usage/tool-usage.module';

import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { McpModernService } from './mcp-modern.service';
import { McpStreamsService } from './mcp-streams.service';

@Module({
  imports: [ToolUsageModule],
  controllers: [McpController],
  providers: [McpService, McpModernService, McpStreamsService],
})
export class McpModule {}
