import { Body, Controller, Delete, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type FastifyReply } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type CreateLargeUploadRequest,
  createLargeUploadRequestSchema,
  type CreateLargeUploadResponse,
  createLargeUploadResponseSchema,
  type LargeUploadListResponse,
  largeUploadListResponseSchema,
  type LargeUploadResponse,
  largeUploadResponseSchema,
  type UploadAttachmentResponse,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession, Public } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { LargeUploadsService } from './large-uploads.service';

/**
 * Large uploads straight into the storage (issue #272): started, read,
 * finished and cancelled with a credential; part addresses signed for the
 * holder of the secret the start returned.
 */
@ApiTags('attachments')
@Controller('api')
export class LargeUploadsController {
  constructor(private readonly uploads: LargeUploadsService) {}

  @Post('workspaces/:workspaceId/large-uploads')
  @ApiBody({ schema: openApiSchema(createLargeUploadRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(createLargeUploadResponseSchema) })
  async start(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(createLargeUploadRequestSchema)) body: CreateLargeUploadRequest,
  ): Promise<CreateLargeUploadResponse> {
    const credential = request.exocortexCredential;
    if (credential === undefined) {
      throw AppError.unauthenticated('Route is not protected by SessionGuard');
    }
    return this.uploads.start({
      workspaceId,
      starter: {
        userId: session.userId,
        credential,
        apiTokenId: request.exocortexApiTokenId,
        credentialExpiresAt: session.expiresAt,
      },
      request: body,
    });
  }

  @Get('workspaces/:workspaceId/large-uploads')
  @ApiOkResponse({ schema: openApiResponseSchema(largeUploadListResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
  ): Promise<LargeUploadListResponse> {
    return this.uploads.list(workspaceId, session.userId);
  }

  @Get('large-uploads/:uploadId')
  @ApiOkResponse({ schema: openApiResponseSchema(largeUploadResponseSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('uploadId') uploadId: string,
  ): Promise<LargeUploadResponse> {
    return this.uploads.get(uploadId, session.userId);
  }

  @Post('large-uploads/:uploadId/complete')
  @ApiOkResponse({ schema: openApiResponseSchema(uploadAttachmentResponseSchema) })
  async complete(
    @CurrentSession() session: VerifiedSession,
    @Param('uploadId') uploadId: string,
  ): Promise<UploadAttachmentResponse> {
    return this.uploads.complete(uploadId, session.userId, currentCorrelationId());
  }

  @Delete('large-uploads/:uploadId')
  @ApiOkResponse({ schema: openApiResponseSchema(largeUploadResponseSchema) })
  async abort(
    @CurrentSession() session: VerifiedSession,
    @Param('uploadId') uploadId: string,
  ): Promise<LargeUploadResponse> {
    return this.uploads.abort(uploadId, session.userId);
  }

  /**
   * A part's pre-signed address, as plain text so a shell script can use it
   * as it is. Public: the secret in the path is the whole of its authority,
   * and it only lets its holder add parts to one upload. Throttled for a
   * client sending several parts at once, well below anything a guess needs.
   */
  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Get('large-uploads/parts/:secret/:partNumber')
  async partUrl(
    @Param('secret') secret: string,
    @Param('partNumber') partNumber: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const url = await this.uploads.signPart(secret, Number(partNumber));
    void reply
      .header('content-type', 'text/plain; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(url);
  }
}
