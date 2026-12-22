import { Body, Controller, Delete, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AskPersonRequest,
  askPersonRequestSchema,
  type AskPersonResponse,
  askPersonResponseSchema,
  type ConnectedAppListResponse,
  connectedAppListResponseSchema,
  type CreateMemoryClientRequest,
  createMemoryClientRequestSchema,
  type CreateMemoryClientResponse,
  createMemoryClientResponseSchema,
  type DisconnectAppResponse,
  disconnectAppResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, zodPipe } from '../common/zod';

import { assertAskPersonFromBrowser } from './ask-person';
import { ConnectionsService } from './connections.service';

/**
 * The OAuth clients connected to the caller's own account. Session or token
 * auth, no admin role -- but `requiredScopeForRequest` puts these paths in the
 * `admin` scope, so an ordinary agent token cannot read or cut connections.
 */
@ApiTags('me')
@Controller('api/me/connections')
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(connectedAppListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<ConnectedAppListResponse> {
    return this.connections.list(session.userId);
  }

  /** Credentials for Home Assistant, which cannot register itself (issue #222). */
  @Post('memory-client')
  @ApiCreatedResponse({ schema: openApiResponseSchema(createMemoryClientResponseSchema) })
  async createMemoryClient(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(createMemoryClientRequestSchema)) body: CreateMemoryClientRequest,
  ): Promise<CreateMemoryClientResponse> {
    return this.connections.createMemoryClient(session.userId, body.redirectUrl);
  }

  /** Whether this client asks its person first (issue #445). */
  @Patch(':clientId/ask-person')
  @ApiOkResponse({ schema: openApiResponseSchema(askPersonResponseSchema) })
  async setAskPerson(
    @CurrentSession() session: VerifiedSession,
    @Param('clientId') clientId: string,
    @Body(zodPipe(askPersonRequestSchema)) body: AskPersonRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<AskPersonResponse> {
    assertAskPersonFromBrowser(request);
    return this.connections.setAskPerson(session.userId, clientId, body.askPerson);
  }

  @Delete(':clientId')
  @ApiOkResponse({ schema: openApiResponseSchema(disconnectAppResponseSchema) })
  async disconnect(
    @CurrentSession() session: VerifiedSession,
    @Param('clientId') clientId: string,
  ): Promise<DisconnectAppResponse> {
    return this.connections.disconnect(session.userId, clientId);
  }
}
