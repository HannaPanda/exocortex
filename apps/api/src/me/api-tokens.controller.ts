import { Body, Controller, Delete, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type ApiTokenListResponse,
  apiTokenListResponseSchema,
  type AskPersonRequest,
  askPersonRequestSchema,
  type AskPersonResponse,
  askPersonResponseSchema,
  type CreateApiTokenRequest,
  createApiTokenRequestSchema,
  type CreateApiTokenResponse,
  createApiTokenResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { ApiTokensService } from './api-tokens.service';
import { assertAskPersonFromBrowser } from './ask-person';

const revokeResponseSchema = z.object({ revoked: z.literal(true) });
type RevokeResponse = z.infer<typeof revokeResponseSchema>;

/** Every user's own API tokens. Session or token auth; no admin role required. */
@ApiTags('me')
@Controller('api/me/api-tokens')
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(apiTokenListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<ApiTokenListResponse> {
    return this.tokens.list(session.userId);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(createApiTokenRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(createApiTokenResponseSchema) })
  async create(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(createApiTokenRequestSchema)) body: CreateApiTokenRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<CreateApiTokenResponse> {
    // An unknown credential is treated as a token holding nothing: fails closed.
    return this.tokens.create(session.userId, body, {
      credential: request.exocortexCredential ?? 'api_token',
      scopes: request.exocortexTokenScopes ?? [],
      ...(request.exocortexApiTokenId === undefined
        ? {}
        : { tokenId: request.exocortexApiTokenId }),
    });
  }

  /** Whether MCP clients with this token ask their person first (issue #445). */
  @Patch(':tokenId/ask-person')
  @ApiBody({ schema: openApiSchema(askPersonRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(askPersonResponseSchema) })
  async setAskPerson(
    @CurrentSession() session: VerifiedSession,
    @Param('tokenId') tokenId: string,
    @Body(zodPipe(askPersonRequestSchema)) body: AskPersonRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<AskPersonResponse> {
    assertAskPersonFromBrowser(request);
    return this.tokens.setAskPerson(session.userId, tokenId, body.askPerson);
  }

  @Delete(':tokenId')
  @ApiOkResponse({ schema: openApiResponseSchema(revokeResponseSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Param('tokenId') tokenId: string,
  ): Promise<RevokeResponse> {
    return this.tokens.revoke(session.userId, tokenId);
  }
}
