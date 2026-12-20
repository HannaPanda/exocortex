import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type SelfNoticeRequest,
  selfNoticeRequestSchema,
  type SelfNoticeResponse,
  selfNoticeResponseSchema,
  type SelfNoticeStatusResponse,
  selfNoticeStatusResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { SelfNoticeService } from './self-notice.service';

/**
 * Which credential a message is counted against (issue #211). An API token
 * by its row, a run of the built-in AI by its run, an OAuth MCP client by the
 * account it acts for, and the browser as the person themselves.
 */
export function selfNoticeCredential(request: AuthenticatedRequest, userId: string): string {
  switch (request.exocortexCredential) {
    case 'api_token':
      return `token:${request.exocortexApiTokenId ?? 'unknown'}`;
    case 'app_token':
      return `app:${request.exocortexAppDeviceId ?? 'unknown'}`;
    case 'service_token':
      return request.exocortexAiRunId === undefined
        ? `service:${userId}`
        : `run:${request.exocortexAiRunId}`;
    default:
      return 'session';
  }
}

/**
 * A message to oneself on one's own channels (issue #211, ADR-135 addendum).
 *
 * The one route a token with only the `notify` scope reaches
 * (`requestClassFor` in `@exocortex/auth`); `write` and `admin` reach it too.
 * A page-confined token may use it as well: it reads and writes no page, and
 * the person it reaches is the token's own owner, who may open any link it
 * carries with their own rights.
 */
@ApiTags('me')
@Controller('api/me/notify')
export class SelfNoticeController {
  constructor(private readonly notices: SelfNoticeService) {}

  @Post()
  // Per address, before anybody is known; the limits per credential and per
  // person are the service's.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(selfNoticeRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(selfNoticeResponseSchema) })
  async send(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(selfNoticeRequestSchema)) body: SelfNoticeRequest,
  ): Promise<SelfNoticeResponse> {
    return this.notices.send(session.userId, selfNoticeCredential(request, session.userId), body);
  }

  /**
   * Whether it arrived (issue #211): per device and chat, and as a whole.
   * A read of one's own message, so every scope reaches it, `notify`
   * included (`tokenMayRequest` in `@exocortex/auth`): a script that may
   * send may also ask what became of what it sent. Another account's
   * message is `not_found`, never `forbidden`.
   */
  @Get(':noticeId')
  @ApiOkResponse({ schema: openApiResponseSchema(selfNoticeStatusResponseSchema) })
  async status(
    @CurrentSession() session: VerifiedSession,
    @Param('noticeId') noticeId: string,
  ): Promise<SelfNoticeStatusResponse> {
    return this.notices.status(session.userId, noticeId);
  }
}
