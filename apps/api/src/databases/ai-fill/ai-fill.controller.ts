import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AiFillCellResultRequest,
  aiFillCellResultRequestSchema,
  type AiFillCellResultResponse,
  aiFillCellResultResponseSchema,
  type AiFillMaterial,
  aiFillMaterialSchema,
  type AiFillRun,
  type AiFillRunDetail,
  aiFillRunDetailSchema,
  type AiFillRunListResponse,
  aiFillRunListResponseSchema,
  aiFillRunSchema,
  type AiFillStartResponse,
  aiFillStartResponseSchema,
  type DatabaseProperty,
  databasePropertySchema,
  type SetDatabasePropertyAiRequest,
  setDatabasePropertyAiRequestSchema,
  type StartAiFillRequest,
  startAiFillRequestSchema,
  type StartAutoAiFillRequest,
  startAutoAiFillRequestSchema,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { CurrentSession } from '../../auth/session.guard';
import { AppError } from '../../common/app-error';
import { currentAiRunId, currentCorrelationId } from '../../common/correlation';
import { readerLocale, type ReaderLocaleHeaders } from '../../common/reader-locale';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../../common/zod';
import { PRISMA } from '../../platform/platform.module';

import { AiFillService } from './ai-fill.service';
import { AiFillConfigService } from './ai-fill-config.service';
import { AiFillWorkerService } from './ai-fill-worker.service';

const listQuerySchema = z.object({
  active: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});
type ListQuery = z.output<typeof listQuerySchema>;

/**
 * What `SessionGuard` names a session made from one of the worker's service
 * tokens (`service:<purpose>`). An MCP client's token says `mcp-tools`.
 */
const WORKER_SESSION_ID = 'service:ai-tools';

/**
 * A column's AI instruction and the batches that fill it (issue #237,
 * ADR-099). The instruction hangs on the property; a batch on the database it
 * fills, and is then addressed by its own id like any AI run.
 */
@ApiTags('databases')
@Controller('api')
export class AiFillController {
  constructor(
    private readonly config: AiFillConfigService,
    private readonly fills: AiFillService,
    private readonly worker: AiFillWorkerService,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
  ) {}

  @Patch('documents/:documentId/properties/:propertyId/ai')
  @ApiBody({ schema: openApiSchema(setDatabasePropertyAiRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(databasePropertySchema) })
  async setInstruction(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Param('propertyId') propertyId: string,
    @Body(zodPipe(setDatabasePropertyAiRequestSchema)) body: SetDatabasePropertyAiRequest,
  ): Promise<DatabaseProperty> {
    return this.config.set({
      collectionDocumentId: documentId,
      propertyId,
      userId: session.userId,
      request: body,
      correlationId: currentCorrelationId(),
    });
  }

  @Delete('documents/:documentId/properties/:propertyId/ai')
  @ApiOkResponse({ schema: openApiResponseSchema(databasePropertySchema) })
  async removeInstruction(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Param('propertyId') propertyId: string,
  ): Promise<DatabaseProperty> {
    return this.config.remove({
      collectionDocumentId: documentId,
      propertyId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }

  @Post('documents/:documentId/ai-fills')
  @ApiBody({ schema: openApiSchema(startAiFillRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillStartResponseSchema) })
  async start(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Body(zodPipe(startAiFillRequestSchema)) body: StartAiFillRequest,
  ): Promise<AiFillStartResponse> {
    return this.fills.start({
      collectionDocumentId: documentId,
      userId: session.userId,
      request: body,
      correlationId: currentCorrelationId(),
    });
  }

  /**
   * The worker's: the automatic fill of one row (ADR-099). Only the worker's
   * own service token reaches it, never a person's session, an `exo_` token
   * or a run's tool loop: a column fills itself, nobody asks for it.
   */
  @Post('documents/:documentId/ai-fills/auto')
  @ApiBody({ schema: openApiSchema(startAutoAiFillRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillStartResponseSchema) })
  async startAutomatic(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Body(zodPipe(startAutoAiFillRequestSchema)) body: StartAutoAiFillRequest,
  ): Promise<AiFillStartResponse> {
    if (session.sessionId !== WORKER_SESSION_ID || currentAiRunId() !== undefined) {
      throw new AppError('ai_fill_worker_only', 'Only the worker may start an automatic fill');
    }
    return this.fills.startAutomatic({
      collectionDocumentId: documentId,
      userId: session.userId,
      request: body,
      correlationId: currentCorrelationId(),
    });
  }

  @Get('documents/:documentId/ai-fills')
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillRunListResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Query(zodPipe(listQuerySchema)) query: ListQuery,
    @Headers() headers: ReaderLocaleHeaders,
  ): Promise<AiFillRunListResponse> {
    return {
      runs: await this.fills.list({
        collectionDocumentId: documentId,
        userId: session.userId,
        active: query.active,
        locale: await readerLocale(this.prisma, session.userId, headers),
      }),
    };
  }

  @Get('ai-fills/:runId')
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillRunDetailSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Headers() headers: ReaderLocaleHeaders,
  ): Promise<AiFillRunDetail> {
    return this.fills.get(
      runId,
      session.userId,
      await readerLocale(this.prisma, session.userId, headers),
    );
  }

  @Post('ai-fills/:runId/cancel')
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillRunSchema) })
  async cancel(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
  ): Promise<AiFillRun> {
    return this.fills.cancel(runId, session.userId, currentCorrelationId());
  }

  @Post('ai-fills/:runId/retry')
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillStartResponseSchema) })
  async retry(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
  ): Promise<AiFillStartResponse> {
    return this.fills.retry(runId, session.userId, currentCorrelationId());
  }

  /** The worker's: what the model may read for one cell. */
  @Get('ai-fills/:runId/cells/:cellId/material')
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillMaterialSchema) })
  async material(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Param('cellId') cellId: string,
  ): Promise<AiFillMaterial> {
    return this.worker.material(runId, cellId, session.userId);
  }

  /** The worker's: the model's answer for one cell. */
  @Post('ai-fills/:runId/cells/:cellId/result')
  @ApiBody({ schema: openApiSchema(aiFillCellResultRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(aiFillCellResultResponseSchema) })
  async result(
    @CurrentSession() session: VerifiedSession,
    @Param('runId') runId: string,
    @Param('cellId') cellId: string,
    @Body(zodPipe(aiFillCellResultRequestSchema)) body: AiFillCellResultRequest,
  ): Promise<AiFillCellResultResponse> {
    return this.worker.result(runId, cellId, session.userId, body);
  }
}
