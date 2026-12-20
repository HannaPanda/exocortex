import { Controller, Delete, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AppDeviceListResponse,
  appDeviceListResponseSchema,
  type RevokeAppDeviceResponse,
  revokeAppDeviceResponseSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema } from '../common/zod';

import { AppAuthService } from './app-auth.service';

/**
 * The apps signed in to the caller's own account (issue #434, ADR-138), and
 * signing one out. `requestClassFor` puts these paths in the `admin` class,
 * like the connections beside them: an app never sees or ends the others,
 * and an agent's token needs the `admin` scope to.
 */
@ApiTags('me')
@Controller('api/me/app-devices')
export class AppDevicesController {
  constructor(private readonly appAuth: AppAuthService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(appDeviceListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<AppDeviceListResponse> {
    return this.appAuth.listDevices(session.userId);
  }

  @Delete(':deviceId')
  @ApiOkResponse({ schema: openApiResponseSchema(revokeAppDeviceResponseSchema) })
  async revoke(
    @CurrentSession() session: VerifiedSession,
    @Param('deviceId') deviceId: string,
  ): Promise<RevokeAppDeviceResponse> {
    return this.appAuth.revokeDevice(session.userId, deviceId);
  }
}
