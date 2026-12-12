import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type MemberMessageRecipientsResponse,
  memberMessageRecipientsResponseSchema,
  type SendMemberMessageRequest,
  sendMemberMessageRequestSchema,
  type SendMemberMessageResponse,
  sendMemberMessageResponseSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { MemberMessagesService } from './member-messages.service';

/**
 * Short messages to somebody one works with, as push (issue #394, ADR-117).
 *
 * Under `/api/me` like the self-addressed push route beside it: a message is
 * from one person to another, and neither of them is a workspace.
 */
@ApiTags('me')
@Controller('api/me/messages')
export class MemberMessagesController {
  constructor(private readonly messages: MemberMessagesService) {}

  /** Everybody this account may write to: shared workspaces and page shares. */
  @Get('recipients')
  @ApiOkResponse({ schema: openApiResponseSchema(memberMessageRecipientsResponseSchema) })
  async recipients(
    @CurrentSession() session: VerifiedSession,
  ): Promise<MemberMessageRecipientsResponse> {
    return this.messages.recipients(session.userId);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(sendMemberMessageRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(sendMemberMessageResponseSchema) })
  async send(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(sendMemberMessageRequestSchema)) body: SendMemberMessageRequest,
  ): Promise<SendMemberMessageResponse> {
    return this.messages.send(session.userId, body);
  }
}
