import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type KnowledgeMapActivityQuery,
  knowledgeMapActivityQuerySchema,
  type KnowledgeMapActivityResponse,
  knowledgeMapActivityResponseSchema,
  type KnowledgeMapQuery,
  knowledgeMapQuerySchema,
  type KnowledgeMapResponse,
  knowledgeMapResponseSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, zodPipe } from '../common/zod';

import { KnowledgeMapService } from './knowledge-map.service';
import { KnowledgeMapActivityService } from './knowledge-map-activity.service';

/** The knowledge map of a workspace (issue #189). */
@ApiTags('workspaces')
@Controller('api/workspaces')
export class KnowledgeMapController {
  constructor(
    private readonly map: KnowledgeMapService,
    private readonly activity: KnowledgeMapActivityService,
  ) {}

  /** Every page as a point and every connection between two pages as a line. */
  @Get(':workspaceId/map')
  @ApiOkResponse({ schema: openApiResponseSchema(knowledgeMapResponseSchema) })
  async mapOf(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Query(zodPipe(knowledgeMapQuerySchema)) query: KnowledgeMapQuery,
  ): Promise<KnowledgeMapResponse> {
    return this.map.get(workspaceId, session.userId, query.exclude);
  }

  /**
   * What was read, written and created in the last hours, oldest first, for
   * the screensaver's time lapse (issue #191). Page ids, kinds, times and the
   * kind of actor; never content, never a name.
   */
  @Get(':workspaceId/map/activity')
  @ApiOkResponse({ schema: openApiResponseSchema(knowledgeMapActivityResponseSchema) })
  async activityOf(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Query(zodPipe(knowledgeMapActivityQuerySchema)) query: KnowledgeMapActivityQuery,
  ): Promise<KnowledgeMapActivityResponse> {
    return this.activity.list(workspaceId, session.userId, query.hours);
  }
}
