import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AccountDeletion,
  type AccountDeletionListResponse,
  accountDeletionListResponseSchema,
  type AccountDeletionPreview,
  accountDeletionPreviewSchema,
  accountDeletionSchema,
  type RequestAccountDeletion,
  requestAccountDeletionSchema,
  type RequestOwnAccountDeletion,
  requestOwnAccountDeletionSchema,
} from '@exocortex/contracts';

import { AdminOnly } from '../auth/admin.guard';
import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AccountDeletionService } from './account-deletion.service';

/**
 * A person deleting their own account (issue #150 stage 2, ADR-131).
 *
 * The preview is a read every surface has (`exo_account_deletion_preview`).
 * The request itself is the browser's alone: it takes the password, locks the
 * account and ends the session it came from, and the service refuses every
 * bearer token, so it is exempt from the tool catalogue with that reason.
 */
@ApiTags('me')
@Controller('api/me/account-deletion')
export class OwnAccountDeletionController {
  constructor(private readonly deletions: AccountDeletionService) {}

  @Get('preview')
  @ApiOkResponse({ schema: openApiResponseSchema(accountDeletionPreviewSchema) })
  async preview(@CurrentSession() session: VerifiedSession): Promise<AccountDeletionPreview> {
    return this.deletions.preview(session.userId);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(requestOwnAccountDeletionSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(accountDeletionSchema) })
  async request(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(requestOwnAccountDeletionSchema)) body: RequestOwnAccountDeletion,
  ): Promise<AccountDeletion> {
    return this.deletions.requestOwn({
      userId: session.userId,
      sessionId: session.sessionId,
      credential: request.exocortexCredential,
      headers: request.headers as Record<string, string | string[] | undefined>,
      password: body.password,
    });
  }
}

/**
 * An admin's side of account deletion (issue #150 stage 2, ADR-131): see what
 * deleting an account would do, ask for it, list every deletion and take a
 * waiting one back. Separate from disabling (`PATCH users/:userId/status`),
 * which is reversible and deletes nothing.
 */
@ApiTags('admin')
@AdminOnly()
@Controller('api/admin')
export class AdminAccountDeletionsController {
  constructor(private readonly deletions: AccountDeletionService) {}

  @Get('users/:userId/deletion-preview')
  @ApiOkResponse({ schema: openApiResponseSchema(accountDeletionPreviewSchema) })
  async preview(@Param('userId') userId: string): Promise<AccountDeletionPreview> {
    return this.deletions.preview(userId);
  }

  @Post('users/:userId/deletion')
  @ApiBody({ schema: openApiSchema(requestAccountDeletionSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(accountDeletionSchema) })
  async request(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body(zodPipe(requestAccountDeletionSchema)) body: RequestAccountDeletion,
  ): Promise<AccountDeletion> {
    return this.deletions.requestForUser({
      userId,
      actorId: session.userId,
      immediate: body.immediate,
      credential: request.exocortexCredential,
    });
  }

  @Get('account-deletions')
  @ApiOkResponse({ schema: openApiResponseSchema(accountDeletionListResponseSchema) })
  async list(): Promise<AccountDeletionListResponse> {
    return this.deletions.list();
  }

  @Post('account-deletions/:deletionId/cancel')
  @ApiCreatedResponse({ schema: openApiResponseSchema(accountDeletionSchema) })
  async cancel(
    @CurrentSession() session: VerifiedSession,
    @Param('deletionId') deletionId: string,
  ): Promise<AccountDeletion> {
    return this.deletions.cancel({ deletionId, actorId: session.userId });
  }
}
