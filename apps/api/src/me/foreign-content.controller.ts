import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type ForeignContentEntry,
  foreignContentEntrySchema,
  type ListForeignContentQuery,
  listForeignContentQuerySchema,
  type ListForeignContentResponse,
  listForeignContentResponseSchema,
  type MarkForeignContentRequest,
  markForeignContentRequestSchema,
  type RevokeForeignMarkResponse,
  revokeForeignMarkResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';
import { workItemActorOf } from '../work-items/work-item-actor';

import { ForeignContentService } from './foreign-content.service';

/**
 * Stored foreign text, and one's own marks that a piece of it is safe
 * (issue #430). Under `/api/me`, because a mark is a person's and counts for
 * their own runs only. Reading is `exo_foreign_content`, withdrawing a mark
 * `exo_foreign_mark_revoke`; setting one is a person's at the browser and no
 * tool (the reason is in `scripts/check-mcp-catalog.mjs`).
 */
@ApiTags('me')
@Controller('api/me/foreign-content')
export class ForeignContentController {
  constructor(private readonly foreign: ForeignContentService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(listForeignContentResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(listForeignContentQuerySchema)) query: ListForeignContentQuery,
  ): Promise<ListForeignContentResponse> {
    return this.foreign.list(session.userId, query);
  }

  /** "Ist sicher". A browser session only; every bearer credential is refused. */
  @Post('marks')
  @ApiBody({ schema: openApiSchema(markForeignContentRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(foreignContentEntrySchema) })
  async mark(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(markForeignContentRequestSchema)) body: MarkForeignContentRequest,
  ): Promise<ForeignContentEntry> {
    return this.foreign.mark(
      { actor: workItemActorOf(session), credential: request.exocortexCredential },
      body,
    );
  }

  @Delete('marks/:markId')
  @ApiOkResponse({ schema: openApiResponseSchema(revokeForeignMarkResponseSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Param('markId') markId: string,
  ): Promise<RevokeForeignMarkResponse> {
    return this.foreign.revoke(session.userId, markId);
  }
}
