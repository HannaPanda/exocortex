import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type CreateNotionImportRequest,
  createNotionImportRequestSchema,
  type NotionImportEntriesQuery,
  notionImportEntriesQuerySchema,
  type NotionImportEntriesResponse,
  notionImportEntriesResponseSchema,
  type NotionImportListResponse,
  notionImportListResponseSchema,
  type NotionImportResponse,
  notionImportResponseSchema,
  type StartNotionImportRequest,
  startNotionImportRequestSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { NotionImportsService } from './notion-imports.service';

/** Starting and listing a workspace's Notion imports (issue #390, ADR-115). */
@ApiTags('workspaces')
@Controller('api/workspaces/:workspaceId/notion-imports')
export class WorkspaceNotionImportsController {
  constructor(private readonly imports: NotionImportsService) {}

  @Post()
  @ApiBody({ schema: openApiSchema(createNotionImportRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(notionImportResponseSchema) })
  async create(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(createNotionImportRequestSchema)) body: CreateNotionImportRequest,
  ): Promise<NotionImportResponse> {
    return {
      import: await this.imports.create({ workspaceId, userId: session.userId, request: body }),
    };
  }

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportListResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
  ): Promise<NotionImportListResponse> {
    return this.imports.list(workspaceId, session.userId);
  }
}

/** One import: its state, its preview and error list, and what can be done with it. */
@ApiTags('notion-imports')
@Controller('api/notion-imports')
export class NotionImportsController {
  constructor(private readonly imports: NotionImportsService) {}

  @Get(':importId')
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportResponseSchema) })
  async read(
    @CurrentSession() session: VerifiedSession,
    @Param('importId') importId: string,
  ): Promise<NotionImportResponse> {
    return { import: await this.imports.read(importId, session.userId) };
  }

  @Get(':importId/entries')
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportEntriesResponseSchema) })
  async entries(
    @CurrentSession() session: VerifiedSession,
    @Param('importId') importId: string,
    @Query(zodPipe(notionImportEntriesQuerySchema)) query: NotionImportEntriesQuery,
  ): Promise<NotionImportEntriesResponse> {
    return this.imports.entries(importId, session.userId, query);
  }

  @Post(':importId/start')
  @ApiBody({ schema: openApiSchema(startNotionImportRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportResponseSchema) })
  async start(
    @CurrentSession() session: VerifiedSession,
    @Param('importId') importId: string,
    @Body(zodPipe(startNotionImportRequestSchema)) body: StartNotionImportRequest,
  ): Promise<NotionImportResponse> {
    return { import: await this.imports.start(importId, session.userId, body) };
  }

  @Post(':importId/cancel')
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportResponseSchema) })
  async cancel(
    @CurrentSession() session: VerifiedSession,
    @Param('importId') importId: string,
  ): Promise<NotionImportResponse> {
    return { import: await this.imports.cancel(importId, session.userId) };
  }

  @Post(':importId/retry')
  @ApiOkResponse({ schema: openApiResponseSchema(notionImportResponseSchema) })
  async retry(
    @CurrentSession() session: VerifiedSession,
    @Param('importId') importId: string,
  ): Promise<NotionImportResponse> {
    return { import: await this.imports.retry(importId, session.userId) };
  }
}
