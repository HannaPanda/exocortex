import { Body, Controller, Delete, Get, Param, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AppDeviceListResponse,
  appDeviceListResponseSchema,
  type RevokeAppDeviceResponse,
  revokeAppDeviceResponseSchema,
  type SetAppDeviceApprovalsRequest,
  setAppDeviceApprovalsRequestSchema,
  type SetAppDeviceApprovalsResponse,
  setAppDeviceApprovalsResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AppApprovalsService } from './app-approvals.service';
import { AppAuthService } from './app-auth.service';

/**
 * The apps signed in to the caller's own account (issue #434, ADR-138), and
 * signing one out. `requestClassFor` puts these paths in the `admin` class,
 * like the connections beside them: an app never sees or ends the others,
 * and an agent's token needs the `admin` scope to.
 *
 * Since issue #438 (ADR-140) each device also carries the switch for
 * deciding approvals in the app, which only a browser session sets.
 */
@ApiTags('me')
@Controller('api/me/app-devices')
export class AppDevicesController {
  constructor(
    private readonly appAuth: AppAuthService,
    private readonly approvals: AppApprovalsService,
  ) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(appDeviceListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<AppDeviceListResponse> {
    return { devices: await this.approvals.list(session.userId) };
  }

  @Delete(':deviceId')
  @ApiOkResponse({ schema: openApiResponseSchema(revokeAppDeviceResponseSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Param('deviceId') deviceId: string,
  ): Promise<RevokeAppDeviceResponse> {
    return this.appAuth.revokeDevice(session.userId, deviceId);
  }

  /**
   * Deciding approvals in the app, on or off for one device (issue #438).
   * A browser session only; on asks for the password.
   */
  @Put(':deviceId/approvals')
  @ApiBody({ schema: openApiSchema(setAppDeviceApprovalsRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(setAppDeviceApprovalsResponseSchema) })
  async setApprovals(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Param('deviceId') deviceId: string,
    @Body(zodPipe(setAppDeviceApprovalsRequestSchema)) body: SetAppDeviceApprovalsRequest,
  ): Promise<SetAppDeviceApprovalsResponse> {
    const device = await this.approvals.setApprovals({
      userId: session.userId,
      sessionId: session.sessionId,
      credential: request.exocortexCredential,
      headers: request.headers as Record<string, string | string[] | undefined>,
      deviceId,
      request: body,
    });
    return { device };
  }
}
