import { Controller, Delete, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type EmbeddingIndexDeleteQuery,
  embeddingIndexDeleteQuerySchema,
  type EmbeddingIndexDeleteResponse,
  embeddingIndexDeleteResponseSchema,
  type EmbeddingIndexListResponse,
  embeddingIndexListResponseSchema,
} from '@exocortex/contracts';

import { AdminOnly } from '../auth/admin.guard';
import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, zodPipe } from '../common/zod';

import { EmbeddingIndexesService } from './embedding-indexes.service';

/** The semantic indexes side by side (ADR-146). A key holds slashes, so it is a query. */
@ApiTags('admin')
@AdminOnly()
@Controller('api/admin/embedding-indexes')
export class EmbeddingIndexesController {
  constructor(private readonly indexes: EmbeddingIndexesService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(embeddingIndexListResponseSchema) })
  async list(): Promise<EmbeddingIndexListResponse> {
    return this.indexes.list();
  }

  /** Deletes an index nothing writes any more; the active and the shadow one are refused. */
  @Delete()
  @ApiQuery({ name: 'key', required: true, type: String })
  @ApiOkResponse({ schema: openApiResponseSchema(embeddingIndexDeleteResponseSchema) })
  async delete(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(embeddingIndexDeleteQuerySchema)) query: EmbeddingIndexDeleteQuery,
  ): Promise<EmbeddingIndexDeleteResponse> {
    return this.indexes.delete(query.key, session.userId);
  }
}
