import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type FastifyReply } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type SetSpeechServerKeyRequest,
  setSpeechServerKeyRequestSchema,
  SPEECH_PART_HEADER,
  SPEECH_PARTS_HEADER,
  type SpeechRequest,
  speechRequestSchema,
  type SpeechServerKey,
  speechServerKeySchema,
  type SpeechStatus,
  speechStatusQuerySchema,
  speechStatusSchema,
  type SpeechTerms,
  speechTermsSchema,
  type SpeechVoicesResponse,
  speechVoicesResponseSchema,
  type UpdateSpeechRequest,
  updateSpeechRequestSchema,
} from '@exocortex/contracts';

import { AdminOnly } from '../auth/admin.guard';
import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { SpeechService } from './speech.service';

/** Reading one's answers out (issue #436, ADR-143). */
@ApiTags('ai')
@Controller('api/ai/speech')
export class SpeechController {
  constructor(private readonly speech: SpeechService) {}

  /**
   * One piece of sound as MP3, sent while it is made. `x-speech-part` and
   * `x-speech-parts` say where in the answer it is; a refusal is an ordinary
   * JSON error and comes before the first byte.
   */
  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(speechRequestSchema) })
  @ApiProduces('audio/mpeg')
  async speak(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(speechRequestSchema)) body: SpeechRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const spoken = await this.speech.speak({
      userId: session.userId,
      credential: request.exocortexCredential,
      request: body,
      correlationId: currentCorrelationId(),
    });
    void reply
      .headers({
        'content-type': 'audio/mpeg',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        // nginx would otherwise hold the sound back until it is whole.
        'x-accel-buffering': 'no',
        [SPEECH_PART_HEADER]: String(spoken.part),
        [SPEECH_PARTS_HEADER]: String(spoken.parts),
      })
      .send(spoken.audio);
  }
}

/** One's own reading out: whether it works, the voice, and the consent. */
@ApiTags('me')
@Controller('api/me/speech')
export class OwnSpeechController {
  constructor(private readonly speech: SpeechService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(speechStatusSchema) })
  async status(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(speechStatusQuerySchema)) query: { workspaceId?: string | undefined },
  ): Promise<SpeechStatus> {
    return this.speech.status(session.userId, query.workspaceId ?? null);
  }

  @Get('voices')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOkResponse({ schema: openApiResponseSchema(speechVoicesResponseSchema) })
  async voices(@CurrentSession() session: VerifiedSession): Promise<SpeechVoicesResponse> {
    return this.speech.voices(session.userId);
  }

  @Patch()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(updateSpeechRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(speechStatusSchema) })
  async update(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(updateSpeechRequestSchema)) body: UpdateSpeechRequest,
  ): Promise<SpeechStatus> {
    return this.speech.update(session.userId, request.exocortexCredential, body);
  }

  @Put('consent')
  @ApiBody({ schema: openApiSchema(speechTermsSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(speechStatusSchema) })
  async grant(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(speechTermsSchema)) terms: SpeechTerms,
  ): Promise<SpeechStatus> {
    return this.speech.grantConsent({
      userId: session.userId,
      credential: request.exocortexCredential,
      terms,
    });
  }

  @Delete('consent')
  @ApiOkResponse({ schema: openApiResponseSchema(speechStatusSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
  ): Promise<SpeechStatus> {
    return this.speech.revokeConsent({
      userId: session.userId,
      credential: request.exocortexCredential,
    });
  }
}

/** The server's ElevenLabs key, which every member may be read to with. */
@ApiTags('admin')
@AdminOnly()
@Controller('api/admin/speech-key')
export class SpeechServerKeyController {
  constructor(private readonly speech: SpeechService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(speechServerKeySchema) })
  async get(): Promise<SpeechServerKey> {
    return this.speech.serverKey();
  }

  @Put()
  @ApiBody({ schema: openApiSchema(setSpeechServerKeyRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(speechServerKeySchema) })
  async set(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(setSpeechServerKeyRequestSchema)) body: SetSpeechServerKeyRequest,
  ): Promise<SpeechServerKey> {
    return this.speech.setServerKey(session.userId, request.exocortexCredential, body.secret);
  }

  @Delete()
  @ApiOkResponse({ schema: openApiResponseSchema(speechServerKeySchema) })
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
  ): Promise<SpeechServerKey> {
    return this.speech.removeServerKey(session.userId, request.exocortexCredential);
  }
}
