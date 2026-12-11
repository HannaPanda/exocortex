import { Module } from '@nestjs/common';

import {
  NotionImportsController,
  WorkspaceNotionImportsController,
} from './notion-imports.controller';
import { NotionImportsService } from './notion-imports.service';

/**
 * Importing a Notion export (issue #390, ADR-115). The module writes rows and
 * enqueues jobs; reading the archive and creating the pages happen in the
 * worker, which creates them through the ordinary routes.
 */
@Module({
  controllers: [WorkspaceNotionImportsController, NotionImportsController],
  providers: [NotionImportsService],
})
export class NotionImportsModule {}
