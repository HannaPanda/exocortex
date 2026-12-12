import { Body, Controller, Param, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type SetWorkItemAutonomyRequest,
  setWorkItemAutonomyRequestSchema,
  type WorkItemResponse,
  workItemResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { workItemActorOf } from './work-item-actor';
import { WorkItemAutonomyService } from './work-item-autonomy.service';

/**
 * Scoped autonomy (issue #208, ADR-118): the pages a person grants a work
 * item's runs to write by themselves. Reading the grant is part of the work
 * item's detail; this is the only way to write it, and only a person at the
 * browser may.
 */
@ApiTags('work-items')
@Controller('api')
export class WorkItemAutonomyController {
  constructor(private readonly autonomy: WorkItemAutonomyService) {}

  @Put('work-items/:workItemId/autonomy')
  @ApiBody({ schema: openApiSchema(setWorkItemAutonomyRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(workItemResponseSchema) })
  async set(
    @CurrentSession() session: VerifiedSession,
    @Param('workItemId') workItemId: string,
    @Body(zodPipe(setWorkItemAutonomyRequestSchema)) body: SetWorkItemAutonomyRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkItemResponse> {
    return this.autonomy.set({
      workItemId,
      actor: workItemActorOf(session),
      viaBrowser: request.exocortexCredential === 'session',
      request: body,
      correlationId: currentCorrelationId(),
    });
  }
}
