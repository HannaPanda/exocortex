import { Body, Controller, Delete, Get, Param, Patch } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type DatabaseDateReminder,
  databaseDateReminderSchema,
  type DatabaseDateRemindersResponse,
  databaseDateRemindersResponseSchema,
  type SetDatabaseDateReminderRequest,
  setDatabaseDateReminderRequestSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../../common/zod';

import { DatabaseDateRemindersService } from './date-reminders.service';

/**
 * The caller's own push reminders on a database's DATE columns (issue #372).
 * No route names another person: a reminder reaches whoever set it.
 */
@ApiTags('databases')
@Controller('api/documents/:documentId')
export class DatabaseDateRemindersController {
  constructor(private readonly reminders: DatabaseDateRemindersService) {}

  @Get('date-reminders')
  @ApiOkResponse({ schema: openApiResponseSchema(databaseDateRemindersResponseSchema) })
  async list(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
  ): Promise<DatabaseDateRemindersResponse> {
    return { reminders: await this.reminders.list(documentId, session.userId) };
  }

  @Patch('properties/:propertyId/reminder')
  @ApiBody({ schema: openApiSchema(setDatabaseDateReminderRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(databaseDateReminderSchema) })
  async set(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Param('propertyId') propertyId: string,
    @Body(zodPipe(setDatabaseDateReminderRequestSchema)) body: SetDatabaseDateReminderRequest,
  ): Promise<DatabaseDateReminder> {
    return this.reminders.set({
      collectionDocumentId: documentId,
      propertyId,
      userId: session.userId,
      request: body,
    });
  }

  @Delete('properties/:propertyId/reminder')
  @ApiOkResponse({ schema: openApiResponseSchema(z.object({ removed: z.boolean() })) })
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Param('propertyId') propertyId: string,
  ): Promise<{ removed: boolean }> {
    return this.reminders.remove({
      collectionDocumentId: documentId,
      propertyId,
      userId: session.userId,
    });
  }
}
