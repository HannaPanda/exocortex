import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canReadDocument, WorkspaceAccessService } from '@exocortex/auth';
import {
  type DatabaseDateReminder,
  type SetDatabaseDateReminderRequest,
  setDatabaseDateReminderRequestSchema,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';

import { AppError } from '../../common/app-error';
import { PRISMA } from '../../platform/platform.module';

type ReminderRow = Prisma.DatabaseDateReminderGetPayload<{
  include: { property: { select: { documentId: true } } };
}>;

function toResponse(row: ReminderRow): DatabaseDateReminder {
  return {
    propertyId: row.propertyId,
    documentId: row.property.documentId,
    leadMinutes: row.leadMinutes,
    allDayHour: row.allDayHour,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * A person's push reminders on the DATE columns of a database (issue #372).
 *
 * Every route acts on the caller's own row and nobody else's: the person who
 * switches a reminder on is the person it reaches. Reading the database is
 * enough to want reminding of its dates, so a reader may switch one on; the
 * sweep reads each row as that person again before it announces anything, so
 * a withdrawn grant silences the reminder with it.
 */
@Injectable()
export class DatabaseDateRemindersService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async list(collectionDocumentId: string, userId: string): Promise<DatabaseDateReminder[]> {
    await this.requireReadableCollection(collectionDocumentId, userId);
    const rows = await this.prisma.databaseDateReminder.findMany({
      where: { userId, property: { documentId: collectionDocumentId } },
      include: { property: { select: { documentId: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toResponse);
  }

  async set(input: {
    collectionDocumentId: string;
    propertyId: string;
    userId: string;
    request: SetDatabaseDateReminderRequest;
  }): Promise<DatabaseDateReminder> {
    await this.requireDateProperty(input.collectionDocumentId, input.propertyId, input.userId);
    const values = setDatabaseDateReminderRequestSchema.parse(input.request);
    const row = await this.prisma.databaseDateReminder.upsert({
      where: { propertyId_userId: { propertyId: input.propertyId, userId: input.userId } },
      create: { propertyId: input.propertyId, userId: input.userId, ...values },
      update: values,
      include: { property: { select: { documentId: true } } },
    });
    return toResponse(row);
  }

  /** Idempotent: removing a reminder that is not there is not an error. */
  async remove(input: {
    collectionDocumentId: string;
    propertyId: string;
    userId: string;
  }): Promise<{ removed: boolean }> {
    await this.requireDateProperty(input.collectionDocumentId, input.propertyId, input.userId);
    const { count } = await this.prisma.databaseDateReminder.deleteMany({
      where: { propertyId: input.propertyId, userId: input.userId },
    });
    return { removed: count > 0 };
  }

  private async requireReadableCollection(documentId: string, userId: string): Promise<void> {
    const context = await this.access.requireDocumentContext(documentId, userId);
    if (context.document.type !== 'COLLECTION') {
      throw AppError.validation('Document is not a database');
    }
    assertPolicy(canReadDocument(context.role, context.document, context.workspaceId));
  }

  private async requireDateProperty(
    collectionDocumentId: string,
    propertyId: string,
    userId: string,
  ): Promise<void> {
    await this.requireReadableCollection(collectionDocumentId, userId);
    const property = await this.prisma.databaseProperty.findFirst({
      where: { id: propertyId, documentId: collectionDocumentId },
      select: { type: true },
    });
    if (property === null) throw AppError.notFound('Property');
    if (property.type !== 'DATE') {
      throw AppError.validation('Only a DATE property can remind');
    }
  }
}
