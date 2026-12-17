import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AiConnectionListResponse,
  aiConnectionListResponseSchema,
  type AiConnectionResponse,
  aiConnectionResponseSchema,
  type AiConnectionRouteResponse,
  aiConnectionRouteResponseSchema,
  type AiConnectionTestResponse,
  aiConnectionTestResponseSchema,
  type CreateAiConnectionRequest,
  createAiConnectionRequestSchema,
  type DeleteAiConnectionResponse,
  deleteAiConnectionResponseSchema,
  personalRoutePurposeSchema,
  type SetAiConnectionRouteRequest,
  setAiConnectionRouteRequestSchema,
  type TestAiConnectionRequest,
  testAiConnectionRequestSchema,
  type UpdateAiConnectionRequest,
  updateAiConnectionRequestSchema,
} from '@exocortex/contracts';

import { CountsAsWrite } from '../auth/request-class.decorator';
import { CurrentSession } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AiConnectionsService } from './ai-connections.service';

/**
 * One's own AI provider connections (issue #406, stage 2, ADR-129).
 *
 * Under `/api/me`, because a key is a person's, not a workspace's: nothing
 * here takes a workspace, and every route answers about the caller's own
 * connections alone. No route answers with a key.
 */
@ApiTags('me')
@Controller('api/me/ai-connections')
export class AiConnectionsController {
  constructor(private readonly connections: AiConnectionsService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(aiConnectionListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<AiConnectionListResponse> {
    return this.connections.list(session.userId);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(createAiConnectionRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(aiConnectionResponseSchema) })
  async create(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(createAiConnectionRequestSchema)) body: CreateAiConnectionRequest,
  ): Promise<AiConnectionResponse> {
    return this.connections.create(session, body);
  }

  /** Tries a key without storing it. */
  @Post('test')
  @CountsAsWrite(
    'Sends the key it is given to a provider outside this deployment, to ask whether it is accepted.',
  )
  @ApiBody({ schema: openApiSchema(testAiConnectionRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiConnectionTestResponseSchema) })
  async test(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(testAiConnectionRequestSchema)) body: TestAiConnectionRequest,
  ): Promise<AiConnectionTestResponse> {
    return this.connections.test(session, body);
  }

  @Patch('routes/:purpose')
  @ApiBody({ schema: openApiSchema(setAiConnectionRouteRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiConnectionRouteResponseSchema) })
  async setRoute(
    @CurrentSession() session: VerifiedSession,
    @Param('purpose') purpose: string,
    @Body(zodPipe(setAiConnectionRouteRequestSchema)) body: SetAiConnectionRouteRequest,
  ): Promise<AiConnectionRouteResponse> {
    const parsed = personalRoutePurposeSchema.safeParse(purpose);
    if (!parsed.success) throw AppError.notFound('Connection order');
    return this.connections.setRoute(session.userId, parsed.data, body);
  }

  @Patch(':connectionId')
  @ApiBody({ schema: openApiSchema(updateAiConnectionRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiConnectionResponseSchema) })
  async update(
    @CurrentSession() session: VerifiedSession,
    @Param('connectionId') connectionId: string,
    @Body(zodPipe(updateAiConnectionRequestSchema)) body: UpdateAiConnectionRequest,
  ): Promise<AiConnectionResponse> {
    return this.connections.update(session, connectionId, body);
  }

  @Delete(':connectionId')
  @ApiOkResponse({ schema: openApiResponseSchema(deleteAiConnectionResponseSchema) })
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Param('connectionId') connectionId: string,
  ): Promise<DeleteAiConnectionResponse> {
    return this.connections.remove(session.userId, connectionId);
  }

  /** Tries the stored key of one's own connection. */
  @Post(':connectionId/test')
  @CountsAsWrite(
    'Sends a stored key to the provider outside this deployment that issued it, to ask whether it is still accepted.',
  )
  @ApiOkResponse({ schema: openApiResponseSchema(aiConnectionTestResponseSchema) })
  async testStored(
    @CurrentSession() session: VerifiedSession,
    @Param('connectionId') connectionId: string,
  ): Promise<AiConnectionTestResponse> {
    return this.connections.testStored(session, connectionId);
  }
}
