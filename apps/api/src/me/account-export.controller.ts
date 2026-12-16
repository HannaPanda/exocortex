import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type FastifyReply, type FastifyRequest } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AccountExport,
  type AccountExportListResponse,
  accountExportListResponseSchema,
  accountExportSchema,
} from '@exocortex/contracts';

import { rangeRequestOf, sendStoredFile } from '../attachments/file-reply';
import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema } from '../common/zod';

import { AccountExportService } from './account-export.service';

/**
 * A person's export of their own data (issue #150, ADR-128).
 *
 * Under `/api/me` because there is exactly one account it can be about: the
 * caller's. Starting one is a write (it queues work and leaves a row); every
 * other route reads. `exo_account_export_start`, `exo_account_export_get` and
 * `exo_account_export_list` are the same three questions for an agent.
 */
@ApiTags('me')
@Controller('api/me/data-exports')
export class AccountExportController {
  constructor(private readonly exports: AccountExportService) {}

  @Post()
  @ApiCreatedResponse({ schema: openApiResponseSchema(accountExportSchema) })
  async start(@CurrentSession() session: VerifiedSession): Promise<AccountExport> {
    return this.exports.start(session.userId);
  }

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(accountExportListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<AccountExportListResponse> {
    return this.exports.list(session.userId);
  }

  @Get(':exportId')
  @ApiOkResponse({ schema: openApiResponseSchema(accountExportSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('exportId') exportId: string,
  ): Promise<AccountExport> {
    return this.exports.get(session.userId, exportId);
  }

  /**
   * The archive itself. Streamed through this process rather than handed out
   * as a signed storage address, so the owner check and the expiry are asked
   * on every request, the way a film's ranges are (ADR-126).
   */
  @Get(':exportId/download')
  async download(
    @CurrentSession() session: VerifiedSession,
    @Param('exportId') exportId: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const file = await this.exports.openDownload(
      session.userId,
      exportId,
      rangeRequestOf(request.headers),
    );
    sendStoredFile(reply, file, 'attachment', { 'cache-control': 'private, no-store' });
  }
}
