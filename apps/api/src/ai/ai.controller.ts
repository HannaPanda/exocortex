import { Body, Controller, Get, Headers, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { type FastifyReply } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AiRun,
  type AiRunChangesResponse,
  aiRunChangesResponseSchema,
  type AiRunInspection,
  aiRunInspectionSchema,
  type AiRunRevertResponse,
  aiRunRevertResponseSchema,
  aiRunSchema,
  type CreateAiRunRequest,
  createAiRunRequestSchema,
  type CreateAiRunResponse,
  createAiRunResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { type ReaderLocaleHeaders } from '../common/reader-locale';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AiService } from './ai.service';
import { RunChangesService } from './run-changes.service';
import { RunInspectionService } from './run-inspection.service';
import { RunEventStreamsService, streamCredentialOf } from './run-stream/run-event-streams.service';
import { parseLastEventId } from './run-stream/run-stream-frames';

@ApiTags('ai')
@Controller('api/ai/runs')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly inspection: RunInspectionService,
    private readonly runChanges: RunChangesService,
    private readonly runStreams: RunEventStreamsService,
  ) {}

  @Post()
  @ApiBody({ schema: openApiSchema(createAiRunRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(createAiRunResponseSchema) })
  async create(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(createAiRunRequestSchema)) body: CreateAiRunRequest,
  ): Promise<CreateAiRunResponse> {
    return {
      run: await this.ai.createRun({
        userId: session.userId,
        request: body,
        correlationId: currentCorrelationId(),
      }),
    };
  }

  @Get(':runId')
  @ApiOkResponse({ schema: openApiResponseSchema(aiRunSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Headers() headers: ReaderLocaleHeaders,
  ): Promise<AiRun> {
    return this.ai.getRun(runId, session.userId, headers);
  }

  /**
   * The run's events as a server-sent event stream, for a client that holds
   * a token rather than the browser's socket (issue #435, ADR-139): the
   * same envelopes `/realtime` delivers, for this run only, resumed after
   * `Last-Event-ID`, and ended with the run, with the credential or with
   * the access behind it. The format is `docs/app-sign-in.md`.
   */
  @Get(':runId/events')
  @ApiProduces('text/event-stream')
  async events(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Req() request: AuthenticatedRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.runStreams.open({
      runId,
      userId: session.userId,
      credential: streamCredentialOf({
        credential: request.exocortexCredential,
        session,
        apiTokenId: request.exocortexApiTokenId,
        appDeviceId: request.exocortexAppDeviceId,
      }),
      lastEventId: parseLastEventId(request.headers['last-event-id']),
      reply,
    });
  }

  /**
   * What the run did and what its prompt was made of (issue #145, ADR-073):
   * a timeline of sizes, names and outcomes, never a prompt or an answer.
   */
  @Get(':runId/inspection')
  @ApiOkResponse({ schema: openApiResponseSchema(aiRunInspectionSchema) })
  async inspect(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Headers() headers: ReaderLocaleHeaders,
  ): Promise<AiRunInspection> {
    return this.inspection.inspect(runId, session.userId, headers);
  }

  /**
   * Which pages and blocks the run changed, and where each block stands now
   * (issue #248): still as the run left it, changed by somebody since, or
   * already back. Reading it changes nothing.
   */
  @Get(':runId/changes')
  @ApiOkResponse({ schema: openApiResponseSchema(aiRunChangesResponseSchema) })
  async changes(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
  ): Promise<AiRunChangesResponse> {
    return this.runChanges.changes(runId, session.userId);
  }

  /**
   * Takes the run back block by block: every block still as the run left it
   * goes back to how it was, every block somebody changed since is left alone
   * and named (issue #248). Partial by nature, so it answers 200 with what it
   * restored and the reading afterwards. Deliberately not a tool (ADR-022).
   */
  @Post(':runId/revert')
  @ApiOkResponse({ schema: openApiResponseSchema(aiRunRevertResponseSchema) })
  async revert(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
  ): Promise<AiRunRevertResponse> {
    return this.runChanges.revert({
      runId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }

  @Post(':runId/cancel')
  @ApiOkResponse({ schema: openApiResponseSchema(aiRunSchema) })
  async cancel(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
  ): Promise<AiRun> {
    return this.ai.cancelRun(runId, session.userId);
  }
}
