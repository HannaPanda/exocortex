import { Module } from '@nestjs/common';

import { ToolUsageController } from './tool-usage.controller';
import { ToolUsageService } from './tool-usage.service';

/** How often each tool is called, over all three surfaces (issue #402, ADR-125). */
@Module({
  controllers: [ToolUsageController],
  providers: [ToolUsageService],
  exports: [ToolUsageService],
})
export class ToolUsageModule {}
