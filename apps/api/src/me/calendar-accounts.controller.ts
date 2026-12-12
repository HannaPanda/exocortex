import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type CalendarAccountListResponse,
  calendarAccountListResponseSchema,
  type CalendarAccountResponse,
  calendarAccountResponseSchema,
  type CalendarAccountSyncResponse,
  calendarAccountSyncResponseSchema,
  type CalendarConnectionCredentials,
  calendarConnectionCredentialsSchema,
  type CalendarConnectionTestResponse,
  calendarConnectionTestResponseSchema,
  type ConnectCalendarAccountRequest,
  connectCalendarAccountRequestSchema,
  type DeleteCalendarAccountResponse,
  deleteCalendarAccountResponseSchema,
  type UpdateCalendarAccountRequest,
  updateCalendarAccountRequestSchema,
} from '@exocortex/contracts';

import { CountsAsWrite } from '../auth/request-class.decorator';
import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { CalendarAccountsService } from './calendar-accounts.service';

/**
 * One's own calendar connections (issue #379, ADR-109).
 *
 * Under `/api/me`, because a calendar login is a person's, not a
 * workspace's: the workspace only says where the mirrors are written. No
 * route here answers with a password, and none takes one without checking
 * it against the server first.
 */
@ApiTags('me')
@Controller('api/me/calendars')
export class CalendarAccountsController {
  constructor(private readonly accounts: CalendarAccountsService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(calendarAccountListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<CalendarAccountListResponse> {
    return this.accounts.list(session.userId);
  }

  /** Tries address, login and password without storing anything. */
  @Post('test')
  @CountsAsWrite(
    'Signs in to a calendar server outside this deployment with the password it is given.',
  )
  @ApiBody({ schema: openApiSchema(calendarConnectionCredentialsSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(calendarConnectionTestResponseSchema) })
  async test(
    @Body(zodPipe(calendarConnectionCredentialsSchema)) body: CalendarConnectionCredentials,
  ): Promise<CalendarConnectionTestResponse> {
    return this.accounts.test(body);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(connectCalendarAccountRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(calendarAccountResponseSchema) })
  async connect(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(connectCalendarAccountRequestSchema)) body: ConnectCalendarAccountRequest,
  ): Promise<CalendarAccountResponse> {
    return this.accounts.connect(session.userId, body);
  }

  @Patch(':accountId')
  @ApiBody({ schema: openApiSchema(updateCalendarAccountRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(calendarAccountResponseSchema) })
  async update(
    @CurrentSession() session: VerifiedSession,
    @Param('accountId') accountId: string,
    @Body(zodPipe(updateCalendarAccountRequestSchema)) body: UpdateCalendarAccountRequest,
  ): Promise<CalendarAccountResponse> {
    return this.accounts.update(session.userId, accountId, body);
  }

  @Delete(':accountId')
  @ApiOkResponse({ schema: openApiResponseSchema(deleteCalendarAccountResponseSchema) })
  async disconnect(
    @CurrentSession() session: VerifiedSession,
    @Param('accountId') accountId: string,
  ): Promise<DeleteCalendarAccountResponse> {
    return this.accounts.disconnect(session.userId, accountId);
  }

  @Post(':accountId/sync')
  @ApiOkResponse({ schema: openApiResponseSchema(calendarAccountSyncResponseSchema) })
  async sync(
    @CurrentSession() session: VerifiedSession,
    @Param('accountId') accountId: string,
  ): Promise<CalendarAccountSyncResponse> {
    return this.accounts.sync(session.userId, accountId);
  }
}
