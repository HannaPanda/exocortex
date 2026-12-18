import { Body, Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type TelegramChannelStatus,
  telegramChannelStatusSchema,
  type TelegramPairingCodeResponse,
  telegramPairingCodeResponseSchema,
  type UnlinkTelegramChannelResponse,
  unlinkTelegramChannelResponseSchema,
  type UpdateTelegramChannelRequest,
  updateTelegramChannelRequestSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { ChannelLinksService } from './channel-links.service';

/**
 * One's own Telegram link (issue #211, ADR-134). Under `/api/me`, because a
 * messenger account is a person's: the workspace only says where the
 * conversations go. No route here answers with a Telegram id.
 */
@ApiTags('me')
@Controller('api/me/channels/telegram')
export class ChannelLinksController {
  constructor(private readonly links: ChannelLinksService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(telegramChannelStatusSchema) })
  async status(@CurrentSession() session: VerifiedSession): Promise<TelegramChannelStatus> {
    return this.links.status(session.userId);
  }

  /** A one-time code to send the bot; shown once, stored as a hash, good for ten minutes. */
  @Post('pairing-code')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiCreatedResponse({ schema: openApiResponseSchema(telegramPairingCodeResponseSchema) })
  async pairingCode(
    @CurrentSession() session: VerifiedSession,
  ): Promise<TelegramPairingCodeResponse> {
    return this.links.createPairingCode(session);
  }

  @Patch()
  @ApiBody({ schema: openApiSchema(updateTelegramChannelRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(telegramChannelStatusSchema) })
  async update(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(updateTelegramChannelRequestSchema)) body: UpdateTelegramChannelRequest,
  ): Promise<TelegramChannelStatus> {
    return this.links.update(session, body);
  }

  @Delete()
  @ApiOkResponse({ schema: openApiResponseSchema(unlinkTelegramChannelResponseSchema) })
  async unlink(@CurrentSession() session: VerifiedSession): Promise<UnlinkTelegramChannelResponse> {
    return this.links.unlink(session);
  }
}
