import { Module } from '@nestjs/common';

import { AttachmentsModule } from '../attachments/attachments.module';
import { OutboxService } from '../common/outbox.service';
import { RealtimeModule } from '../realtime/realtime.module';
import { SearchModule } from '../search/search.module';

import { AgentReadNoticeService } from './agent-read-notice.service';
import { CollaborationBridgeService } from './collaboration-bridge.service';
import { CollaborationTicketService } from './collaboration-ticket.service';
import { DeletedFilesController } from './deleted-files.controller';
import { DeletedFilesService } from './deleted-files.service';
import { DocumentActivityService } from './document-activity.service';
import { DocumentContentService } from './document-content.service';
import { DocumentCoverService } from './document-cover.service';
import { DocumentDiffController } from './document-diff.controller';
import { DocumentDiffService } from './document-diff.service';
import { DocumentEditController } from './document-edit.controller';
import { DocumentEditService } from './document-edit.service';
import { DocumentExportController } from './document-export.controller';
import { DocumentFragmentController } from './document-fragment.controller';
import { DocumentFragmentService } from './document-fragment.service';
import { DocumentLinksService } from './document-links.service';
import { DocumentMarkdownService } from './document-markdown.service';
import { DocumentMoveService } from './document-move.service';
import { DocumentOverviewController } from './document-overview.controller';
import { DocumentOverviewService } from './document-overview.service';
import { DocumentPlacementService } from './document-placement.service';
import { DocumentSectionExtractService } from './document-section-extract.service';
import { DocumentSnapshotService } from './document-snapshot.service';
import { DocumentTrashService } from './document-trash.service';
import { DocumentTreeService } from './document-tree.service';
import { DocumentWriteCommitService } from './document-write-commit.service';
import { DocumentsController, WorkspaceDocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { PageHistoryController } from './page-history.controller';
import { PageHistoryService } from './page-history.service';
import { PageLinkIdentityService } from './page-link-identity.service';
import { RelatedDocumentsService } from './related-documents.service';

@Module({
  // `SearchModule` for its search adapter: "verwandte Notizen" is a
  // nearest-neighbour read over the same vectors the search box uses.
  imports: [RealtimeModule, AttachmentsModule, SearchModule],
  controllers: [
    WorkspaceDocumentsController,
    DocumentsController,
    DocumentOverviewController,
    DocumentDiffController,
    PageHistoryController,
    DocumentFragmentController,
    DocumentEditController,
    DocumentExportController,
    DeletedFilesController,
  ],
  providers: [
    DocumentsService,
    DocumentTreeService,
    DocumentTrashService,
    DeletedFilesService,
    DocumentMoveService,
    DocumentCoverService,
    DocumentOverviewService,
    DocumentMarkdownService,
    DocumentSnapshotService,
    DocumentDiffService,
    PageHistoryService,
    DocumentFragmentService,
    DocumentActivityService,
    DocumentContentService,
    DocumentEditService,
    DocumentSectionExtractService,
    DocumentWriteCommitService,
    DocumentLinksService,
    RelatedDocumentsService,
    DocumentPlacementService,
    PageLinkIdentityService,
    CollaborationTicketService,
    CollaborationBridgeService,
    AgentReadNoticeService,
    OutboxService,
  ],
  exports: [
    DocumentsService,
    DocumentOverviewService,
    DocumentMarkdownService,
    DocumentSnapshotService,
    // Taking one AI run back restores blocks through the same path a person
    // uses in the snapshot comparison (issue #248).
    DocumentDiffService,
    DocumentActivityService,
    DocumentContentService,
    DocumentEditService,
    DocumentLinksService,
    DocumentFragmentService,
    RelatedDocumentsService,
  ],
})
export class DocumentsModule {}
