import { Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type DeletedFilesRequest,
  deletedFilesRequestSchema,
  type DeletedFilesResponse,
  deletedFilesResponseSchema,
  type RestoreFileResponse,
  restoreFileResponseSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, zodPipe } from '../common/zod';

import { DeletedFilesService } from './deleted-files.service';

/** The trash for files (issue #413); putting one in is `DELETE /api/attachments/:id`. */
@ApiTags('attachments')
@Controller('api')
export class DeletedFilesController {
  constructor(private readonly files: DeletedFilesService) {}

  @Get('workspaces/:workspaceId/trash/files')
  @ApiQuery({ name: 'documentId', required: false })
  @ApiOkResponse({ schema: openApiResponseSchema(deletedFilesResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Query(zodPipe(deletedFilesRequestSchema)) query: DeletedFilesRequest,
  ): Promise<DeletedFilesResponse> {
    return this.files.list({
      workspaceId,
      userId: session.userId,
      ...(query.documentId === undefined ? {} : { documentId: query.documentId }),
    });
  }

  @Post('attachments/:attachmentId/restore')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiResponseSchema(restoreFileResponseSchema) })
  async restore(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
  ): Promise<RestoreFileResponse> {
    return this.files.restore({
      attachmentId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }

  /** Only a file that is in the trash already; nothing brings it back. */
  @Delete('attachments/:attachmentId/permanently')
  @HttpCode(204)
  async purge(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
  ): Promise<void> {
    await this.files.purge({
      attachmentId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }
}
