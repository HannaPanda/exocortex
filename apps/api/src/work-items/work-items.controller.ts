import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';

import { tokenHasScope, type VerifiedSession } from '@exocortex/auth';
import {
  type AddWorkItemNoteRequest,
  addWorkItemNoteRequestSchema,
  type CreateWorkItemRequest,
  createWorkItemRequestSchema,
  type DeleteWorkItemResponse,
  deleteWorkItemResponseSchema,
  type ListWorkCheckpointsQuery,
  listWorkCheckpointsQuerySchema,
  type ListWorkItemsQuery,
  listWorkItemsQuerySchema,
  type RecordWorkCheckpointRequest,
  recordWorkCheckpointRequestSchema,
  type StartWorkItemRunRequest,
  startWorkItemRunRequestSchema,
  type StartWorkItemRunResponse,
  startWorkItemRunResponseSchema,
  type UpdateWorkItemRequest,
  updateWorkItemRequestSchema,
  type WorkCheckpointListResponse,
  workCheckpointListResponseSchema,
  type WorkCheckpointResponse,
  workCheckpointResponseSchema,
  type WorkItemListResponse,
  workItemListResponseSchema,
  type WorkItemResponse,
  workItemResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { workItemActorOf } from './work-item-actor';
import { WorkItemCheckpointsService } from './work-item-checkpoints.service';
import { WorkItemsService } from './work-items.service';

/**
 * Whether this credential may loosen a work item's write mode (issue #141):
 * a person in the browser, or a token that may write pages itself. Not the
 * built-in AI's service token, and not a token that may only propose, since
 * either would be lifting the mode it is itself held to.
 */
export function mayLoosenWriteMode(request: AuthenticatedRequest): boolean {
  if (request.exocortexCredential === 'session') return true;
  return (
    request.exocortexCredential === 'api_token' &&
    tokenHasScope(request.exocortexTokenScopes ?? [], 'write')
  );
}

/**
 * Delegated work (issue #138, ADR-066).
 *
 * Every write names the run it comes from (`fromRun`, the signed run id of a
 * service token, issue #425), so the services can hold a run of the built-in
 * AI to its own work; a person and an agent's own token name none.
 *
 * The list and creation hang under the workspace; everything else addresses
 * one item by its id. A note and a run are sub-resources rather than fields of
 * the PATCH, because both are events with a life of their own -- a note is
 * never edited, and a run is a job in the queue.
 */
@ApiTags('work-items')
@Controller('api')
export class WorkItemsController {
  constructor(
    private readonly workItems: WorkItemsService,
    private readonly checkpoints: WorkItemCheckpointsService,
  ) {}

  @Get('workspaces/:workspaceId/work-items')
  @ApiQuery({ name: 'status', required: false, isArray: true })
  @ApiQuery({ name: 'assignee', required: false })
  @ApiQuery({ name: 'requester', required: false })
  @ApiQuery({ name: 'parentId', required: false })
  @ApiQuery({ name: 'open', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ schema: openApiResponseSchema(workItemListResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Query(zodPipe(listWorkItemsQuerySchema)) query: ListWorkItemsQuery,
  ): Promise<WorkItemListResponse> {
    return this.workItems.list({ workspaceId, userId: session.userId, query });
  }

  @Post('workspaces/:workspaceId/work-items')
  @ApiBody({ schema: openApiSchema(createWorkItemRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(workItemResponseSchema) })
  async create(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(createWorkItemRequestSchema)) body: CreateWorkItemRequest,
  ): Promise<WorkItemResponse> {
    const actor = workItemActorOf(session);
    return this.workItems.create({
      workspaceId,
      actor,
      request: body,
      correlationId: currentCorrelationId(),
      // The same credentials that may loosen a write mode (issue #143).
      mayChooseProfile: mayLoosenWriteMode(request),
      fromRun: actor.runId,
    });
  }

  @Get('work-items/:workItemId')
  @ApiOkResponse({ schema: openApiResponseSchema(workItemResponseSchema) })
  async get(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
  ): Promise<WorkItemResponse> {
    return this.workItems.get({ workItemId, userId: session.userId });
  }

  @Patch('work-items/:workItemId')
  @ApiBody({ schema: openApiSchema(updateWorkItemRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(workItemResponseSchema) })
  async update(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Body(zodPipe(updateWorkItemRequestSchema)) body: UpdateWorkItemRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkItemResponse> {
    const actor = workItemActorOf(session);
    return this.workItems.update({
      workItemId,
      actor,
      request: body,
      correlationId: currentCorrelationId(),
      mayLoosenWriteMode: mayLoosenWriteMode(request),
      fromRun: actor.runId,
    });
  }

  @Delete('work-items/:workItemId')
  @ApiOkResponse({ schema: openApiResponseSchema(deleteWorkItemResponseSchema) })
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
  ): Promise<DeleteWorkItemResponse> {
    return this.workItems.remove({
      workItemId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
      actor: workItemActorOf(session),
    });
  }

  @Post('work-items/:workItemId/notes')
  @ApiBody({ schema: openApiSchema(addWorkItemNoteRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(workItemResponseSchema) })
  async addNote(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Body(zodPipe(addWorkItemNoteRequestSchema)) body: AddWorkItemNoteRequest,
  ): Promise<WorkItemResponse> {
    const actor = workItemActorOf(session);
    return this.workItems.addNote({
      workItemId,
      actor,
      request: body,
      correlationId: currentCorrelationId(),
      fromRun: actor.runId,
    });
  }

  @Post('work-items/:workItemId/runs')
  @ApiBody({ schema: openApiSchema(startWorkItemRunRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(startWorkItemRunResponseSchema) })
  async startRun(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Body(zodPipe(startWorkItemRunRequestSchema)) body: StartWorkItemRunRequest,
  ): Promise<StartWorkItemRunResponse> {
    const actor = workItemActorOf(session);
    return this.workItems.startRun({
      workItemId,
      actor,
      request: body,
      correlationId: currentCorrelationId(),
      fromRun: actor.runId,
    });
  }

  @Get('work-items/:workItemId/checkpoints')
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ schema: openApiResponseSchema(workCheckpointListResponseSchema) })
  async listCheckpoints(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Query(zodPipe(listWorkCheckpointsQuerySchema)) query: ListWorkCheckpointsQuery,
  ): Promise<WorkCheckpointListResponse> {
    return this.checkpoints.list({ workItemId, userId: session.userId, query });
  }

  /** Where the work stands (issue #142); fields left out carry the previous state forward. */
  @Post('work-items/:workItemId/checkpoints')
  @ApiBody({ schema: openApiSchema(recordWorkCheckpointRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(workCheckpointResponseSchema) })
  async recordCheckpoint(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Body(zodPipe(recordWorkCheckpointRequestSchema)) body: RecordWorkCheckpointRequest,
  ): Promise<WorkCheckpointResponse> {
    const actor = workItemActorOf(session);
    return this.checkpoints.record({
      workItemId,
      actor,
      request: body,
      correlationId: currentCorrelationId(),
      fromRun: actor.runId,
    });
  }
}
