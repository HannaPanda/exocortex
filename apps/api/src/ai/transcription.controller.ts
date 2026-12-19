import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type GrantTranscriptionConsentRequest,
  grantTranscriptionConsentRequestSchema,
  idSchema,
  type TranscribeResponse,
  transcribeResponseSchema,
  TRANSCRIPTION_MAX_BYTES,
  type TranscriptionRecord,
  transcriptionRecordSchema,
  transcriptionStatusQuerySchema,
  type TranscriptionStatusResponse,
  transcriptionStatusResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { readUploadedFile } from '../common/multipart';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { TranscriptionService } from './transcription.service';

/**
 * A voice message turned into text (issue #211, ADR-136). Multipart, with
 * `workspaceId` and, optionally, `durationSeconds` as fields before the
 * file. Waits for the text and answers it; nothing here stores the text.
 */
@ApiTags('ai')
@Controller('api/ai/transcriptions')
export class TranscriptionController {
  constructor(private readonly transcriptions: TranscriptionService) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiCreatedResponse({ schema: openApiResponseSchema(transcribeResponseSchema) })
  async transcribe(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
  ): Promise<TranscribeResponse> {
    if (request.exocortexCredential === 'service_token') {
      throw new AppError(
        'transcription_from_run',
        'A run of the built-in AI has text; voice messages are a person’s input',
      );
    }
    const file = await readUploadedFile(request, TRANSCRIPTION_MAX_BYTES);
    const workspaceId = idSchema.safeParse(file.fields.workspaceId);
    if (!workspaceId.success) {
      throw AppError.validation('Name the workspace as a field before the file (workspaceId)');
    }
    const declared = z.coerce
      .number()
      .nonnegative()
      .max(86_400)
      .safeParse(file.fields.durationSeconds);
    return this.transcriptions.transcribe({
      userId: session.userId,
      credential: request.exocortexCredential,
      workspaceId: workspaceId.data,
      body: file.body,
      declaredSeconds:
        file.fields.durationSeconds === undefined || !declared.success ? null : declared.data,
      correlationId: currentCorrelationId(),
    });
  }

  /** One of the caller's own voice messages: how it ended, never what was said. */
  @Get(':transcriptionId')
  @ApiOkResponse({ schema: openApiResponseSchema(transcriptionRecordSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('transcriptionId') transcriptionId: string,
  ): Promise<TranscriptionRecord> {
    return this.transcriptions.get(session.userId, transcriptionId);
  }
}

/**
 * One's own voice messages: whether they are available here, the consent and
 * the recent ones (issue #211, ADR-136). Consenting and withdrawing take a
 * browser session; reading is open to every credential of the person.
 */
@ApiTags('me')
@Controller('api/me/transcription')
export class OwnTranscriptionController {
  constructor(private readonly transcriptions: TranscriptionService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(transcriptionStatusResponseSchema) })
  async status(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(transcriptionStatusQuerySchema)) query: { workspaceId?: string | undefined },
  ): Promise<TranscriptionStatusResponse> {
    return this.transcriptions.status(session.userId, query.workspaceId);
  }

  @Put('consent')
  @ApiBody({ schema: openApiSchema(grantTranscriptionConsentRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(transcriptionStatusResponseSchema) })
  async grant(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(grantTranscriptionConsentRequestSchema)) body: GrantTranscriptionConsentRequest,
  ): Promise<TranscriptionStatusResponse> {
    return this.transcriptions.grantConsent({
      userId: session.userId,
      credential: request.exocortexCredential,
      terms: body,
    });
  }

  @Delete('consent')
  @ApiOkResponse({ schema: openApiResponseSchema(transcriptionStatusResponseSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
  ): Promise<TranscriptionStatusResponse> {
    return this.transcriptions.revokeConsent({
      userId: session.userId,
      credential: request.exocortexCredential,
    });
  }
}
