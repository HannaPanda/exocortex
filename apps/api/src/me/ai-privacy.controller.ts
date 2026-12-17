import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AiPrivacyQuery,
  aiPrivacyQuerySchema,
  type AiPrivacyResponse,
  aiPrivacyResponseSchema,
  type AiUsageQuery,
  aiUsageQuerySchema,
  type MyAiUsageResponse,
  myAiUsageResponseSchema,
  type SetAiPrivacyRequest,
  setAiPrivacyRequestSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AiPrivacyService } from './ai-privacy.service';

/**
 * Which providers may see one's work, and what one's own connections spent
 * (issue #406, stage 4, ADR-129). Both answer about the caller alone.
 */
@ApiTags('me')
@Controller('api/me')
export class AiPrivacyController {
  constructor(private readonly privacy: AiPrivacyService) {}

  @Get('ai-privacy')
  @ApiQuery({ name: 'workspaceId', required: false, type: String })
  @ApiOkResponse({ schema: openApiResponseSchema(aiPrivacyResponseSchema) })
  async read(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(aiPrivacyQuerySchema)) query: AiPrivacyQuery,
  ): Promise<AiPrivacyResponse> {
    return this.privacy.read(session.userId, query.workspaceId);
  }

  @Patch('ai-privacy')
  @ApiBody({ schema: openApiSchema(setAiPrivacyRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiPrivacyResponseSchema) })
  async set(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(setAiPrivacyRequestSchema)) body: SetAiPrivacyRequest,
  ): Promise<AiPrivacyResponse> {
    return this.privacy.set(session, body);
  }

  @Get('ai-usage')
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiOkResponse({ schema: openApiResponseSchema(myAiUsageResponseSchema) })
  async usage(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(aiUsageQuerySchema)) query: AiUsageQuery,
  ): Promise<MyAiUsageResponse> {
    return this.privacy.usage(session.userId, query);
  }
}
