import { Module } from '@nestjs/common';

import { OutboxService } from '../common/outbox.service';
import { RealtimeModule } from '../realtime/realtime.module';

import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { CellFileCopyService } from './cell-file-copy.service';
import { CellFilesService } from './cell-files.service';
import { DirectDownloadsService } from './direct-downloads.service';
import { DownloadTicketsController } from './download-tickets.controller';
import { DownloadTicketsService } from './download-tickets.service';
import { ImageEditService } from './image-edit.service';
import { LargeUploadsController } from './large-uploads.controller';
import { LargeUploadsService } from './large-uploads.service';
import { UploadTicketsController } from './upload-tickets.controller';
import { UploadTicketsService } from './upload-tickets.service';

@Module({
  // A file uploaded into a database cell tells open tables (issue #245).
  imports: [RealtimeModule],
  controllers: [
    AttachmentsController,
    UploadTicketsController,
    DownloadTicketsController,
    LargeUploadsController,
  ],
  providers: [
    AttachmentsService,
    ImageEditService,
    CellFilesService,
    CellFileCopyService,
    UploadTicketsService,
    DownloadTicketsService,
    LargeUploadsService,
    DirectDownloadsService,
    OutboxService,
  ],
  // The copy is for the services that copy a row: templates and duplicating
  // rows (issue #316).
  exports: [AttachmentsService, CellFileCopyService],
})
export class AttachmentsModule {}
