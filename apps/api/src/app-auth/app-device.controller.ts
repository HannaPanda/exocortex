import { Body, Controller, Get, HttpCode, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AppDecisionChallengeRequest,
  appDecisionChallengeRequestSchema,
  type AppDecisionChallengeResponse,
  appDecisionChallengeResponseSchema,
  type AppDecisionRequest,
  appDecisionRequestSchema,
  type AppDecisionResponse,
  appDecisionResponseSchema,
  type AppDeviceState,
  appDeviceStateSchema,
  type AppKeyEnrollmentChallenge,
  appKeyEnrollmentChallengeSchema,
  type RegisterAppKeyRequest,
  registerAppKeyRequestSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AppApprovalsService } from './app-approvals.service';
import { AppDecisionsService } from './app-decisions.service';

/**
 * The signed-in app's own device (issue #438, ADR-140): where it reads
 * whether approvals are on, hands in its key while the browser's window is
 * open, and decides with a signature.
 *
 * Every route answers the app's own access token and nothing else: a
 * browser session, an `exo_` token, an agent and a run are refused with
 * `app_device_only`, because the device is the one the token names. The
 * three writes are in `APP_TOKEN_WRITES`; deciding itself still needs the
 * signature of the device key on a one-time challenge, so the token alone
 * decides nothing.
 */
@ApiTags('app')
@Controller('api/app-device')
export class AppDeviceController {
  constructor(
    private readonly approvals: AppApprovalsService,
    private readonly decisions: AppDecisionsService,
  ) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(appDeviceStateSchema) })
  async state(@Req() request: AuthenticatedRequest): Promise<AppDeviceState> {
    return this.approvals.state(appDeviceOf(request));
  }

  @Post('key/challenge')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkResponse({ schema: openApiResponseSchema(appKeyEnrollmentChallengeSchema) })
  async keyChallenge(@Req() request: AuthenticatedRequest): Promise<AppKeyEnrollmentChallenge> {
    return this.approvals.enrollmentChallenge(appDeviceOf(request));
  }

  @Put('key')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(registerAppKeyRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(appDeviceStateSchema) })
  async registerKey(
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(registerAppKeyRequestSchema)) body: RegisterAppKeyRequest,
  ): Promise<AppDeviceState> {
    return this.approvals.registerKey(appDeviceOf(request), body);
  }

  @Post('decision-challenges')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(appDecisionChallengeRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(appDecisionChallengeResponseSchema) })
  async decisionChallenge(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(appDecisionChallengeRequestSchema)) body: AppDecisionChallengeRequest,
  ): Promise<AppDecisionChallengeResponse> {
    return this.decisions.challenge({
      userId: session.userId,
      deviceId: appDeviceOf(request),
      request: body,
    });
  }

  @Post('decisions')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiBody({ schema: openApiSchema(appDecisionRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(appDecisionResponseSchema) })
  async decide(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(appDecisionRequestSchema)) body: AppDecisionRequest,
  ): Promise<AppDecisionResponse> {
    return this.decisions.decide({
      userId: session.userId,
      deviceId: appDeviceOf(request),
      request: body,
      correlationId: currentCorrelationId(),
    });
  }
}

/** The device the app's access token names; anything else is refused. */
function appDeviceOf(request: AuthenticatedRequest): string {
  const deviceId = request.exocortexAppDeviceId;
  if (request.exocortexCredential !== 'app_token' || deviceId === undefined) {
    throw new AppError('app_device_only', 'Only the signed-in app itself reaches its device');
  }
  return deviceId;
}
