import { Controller, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { verifyServiceToken } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { type ChannelApprovalAnswerResponse } from '@exocortex/contracts';

import { Public } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { API_ENV } from '../common/logger.provider';

import { ChannelApprovalsService } from './channel-approvals.service';

/**
 * Redeems a button pressed under a Telegram notice (issue #211, ADR-137).
 *
 * Called by the worker alone, after it took the press off the inbound queue.
 * `@Public()` so `SessionGuard` steps aside: its authority is a service token
 * of the purpose `channel-approval`, checked here and accepted nowhere else,
 * so neither a session nor a run's `ai-tools` token nor an `exo_` token
 * reaches this route, and the token reaches no other. The request names a
 * stored press and nothing more; who pressed and what the button means is
 * read from the database. Kept out of the OpenAPI document and the tool
 * catalogue: no client of this API calls it.
 */
@ApiExcludeController()
@Controller('api/channels/telegram')
export class ChannelApprovalsController {
  constructor(
    private readonly approvals: ChannelApprovalsService,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('approvals/:updateRowId')
  @HttpCode(200)
  async answer(
    @Headers('authorization') authorization: unknown,
    @Param('updateRowId') updateRowId: string,
  ): Promise<ChannelApprovalAnswerResponse> {
    const secret = this.env.SERVICE_TOKEN_SECRET;
    if (secret === undefined || this.env.TELEGRAM_WEBHOOK_SECRET === undefined) {
      throw AppError.notFound('Route');
    }
    const token =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length).trim()
        : '';
    const verified = verifyServiceToken({ secret, token, expectedPurpose: 'channel-approval' });
    if (!verified.valid) throw AppError.unauthenticated('Not a channel approval token');
    return this.approvals.answer({
      updateRowId,
      tokenUserId: verified.claims.userId,
      correlationId: currentCorrelationId(),
    });
  }
}
