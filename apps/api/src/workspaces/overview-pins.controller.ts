import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type CreateOverviewPinRequest,
  createOverviewPinRequestSchema,
  type CreateOverviewPinResponse,
  createOverviewPinResponseSchema,
  type RemoveOverviewPinResponse,
  removeOverviewPinResponseSchema,
  type WorkspaceOverviewLayout,
  type WorkspaceOverviewLayoutPatch,
  workspaceOverviewLayoutPatchSchema,
  workspaceOverviewLayoutSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { OverviewPinsService } from './overview-pins.service';

/**
 * A workspace's start page as the caller arranged it, with the boxes they
 * pinned to it (issue #432). Under the workspace because a pinned box
 * belongs to one; every answer is the caller's own and names a target only
 * while the caller may read it.
 */
@ApiTags('workspaces')
@Controller('api/workspaces/:workspaceId/overview')
export class OverviewPinsController {
  constructor(private readonly pins: OverviewPinsService) {}

  @Get('layout')
  @ApiOkResponse({ schema: openApiResponseSchema(workspaceOverviewLayoutSchema) })
  async layout(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
  ): Promise<WorkspaceOverviewLayout> {
    return this.pins.layout(workspaceId, session.userId);
  }

  @Patch('layout')
  @ApiBody({ schema: openApiSchema(workspaceOverviewLayoutPatchSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(workspaceOverviewLayoutSchema) })
  async change(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(workspaceOverviewLayoutPatchSchema)) body: WorkspaceOverviewLayoutPatch,
  ): Promise<WorkspaceOverviewLayout> {
    return this.pins.change(workspaceId, session.userId, body);
  }

  @Post('pins')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(createOverviewPinRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(createOverviewPinResponseSchema) })
  async pin(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(createOverviewPinRequestSchema)) body: CreateOverviewPinRequest,
  ): Promise<CreateOverviewPinResponse> {
    return this.pins.pin(workspaceId, session.userId, body);
  }

  @Delete('pins/:pinId')
  @ApiOkResponse({ schema: openApiResponseSchema(removeOverviewPinResponseSchema) })
  async unpin(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Param('pinId') pinId: string,
  ): Promise<RemoveOverviewPinResponse> {
    return this.pins.unpin(workspaceId, session.userId, pinId);
  }
}
