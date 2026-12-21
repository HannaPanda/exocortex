import { Body, Controller, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { verifyServiceToken } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type CallApprovalRaiseRequest,
  callApprovalRaiseRequestSchema,
  type CallApprovalRaiseResponse,
} from '@exocortex/contracts';

import { Public } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { API_ENV } from '../common/logger.provider';
import { zodPipe } from '../common/zod';

import { CallApprovalRequestsService } from './call-approval-requests.service';

/**
 * A run of a work item lays a refused call before the requester (issue #441,
 * ADR-141 addendum).
 *
 * Called by the worker's tool loop alone, when the run names a call the
 * foreign-text lock refused (`exo_chat_call_approval`). `@Public()` so
 * `SessionGuard` steps aside: its authority is a service token of the purpose
 * `call-approval`, checked here and accepted nowhere else, with the run's id
 * signed into it and named again in the path. So neither a session, nor the
 * run's own `ai-tools` token, nor an `exo_` token reaches this route, and the
 * token reaches no other. Kept out of the OpenAPI document and the tool
 * catalogue: a model names the call by its number in the loop, never here.
 */
@ApiExcludeController()
@Controller('api/ai/runs')
export class CallApprovalRequestsController {
  constructor(
    private readonly requests: CallApprovalRequestsService,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post(':runId/call-approvals')
  @HttpCode(200)
  async raise(
    @Headers('authorization') authorization: unknown,
    @Param('runId') runId: string,
    @Body(zodPipe(callApprovalRaiseRequestSchema)) body: CallApprovalRaiseRequest,
  ): Promise<CallApprovalRaiseResponse> {
    const secret = this.env.SERVICE_TOKEN_SECRET;
    if (secret === undefined) throw AppError.notFound('Route');
    const token =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length).trim()
        : '';
    const verified = verifyServiceToken({ secret, token, expectedPurpose: 'call-approval' });
    if (!verified.valid || verified.claims.runId !== runId) {
      throw AppError.unauthenticated('Not a call approval token for this run');
    }
    return this.requests.raise({
      runId,
      userId: verified.claims.userId,
      request: body,
      correlationId: currentCorrelationId(),
    });
  }
}
