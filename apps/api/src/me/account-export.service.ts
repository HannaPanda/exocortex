import { Inject, Injectable } from '@nestjs/common';

import {
  ACCOUNT_EXPORT_DAILY_LIMIT,
  type AccountExport,
  type AccountExportListResponse,
  type AccountExportStatus,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import {
  type AccountExportStatus as AccountExportStatusRow,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import {
  openStoredFile,
  type RangeRequest,
  type StoredFileDownload,
} from '../attachments/file-reply';
import { AppError } from '../common/app-error';
import {
  currentConfinedWorkspace,
  currentCorrelationId,
  currentPageScopeRestriction,
} from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many exports the list shows: enough for a week of asking, never a history. */
const LIST_LIMIT = 20;

const STATUS_TO_CONTRACT: Record<AccountExportStatusRow, AccountExportStatus> = {
  PENDING: 'pending',
  RUNNING: 'running',
  READY: 'ready',
  FAILED: 'failed',
  EXPIRED: 'expired',
};

const EXPORT_SELECT = {
  id: true,
  status: true,
  requestedAt: true,
  startedAt: true,
  finishedAt: true,
  expiresAt: true,
  storageKey: true,
  byteSize: true,
  counts: true,
  errorCode: true,
} as const;

interface ExportRow {
  id: string;
  status: AccountExportStatusRow;
  requestedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  expiresAt: Date | null;
  storageKey: string | null;
  byteSize: number | null;
  counts: unknown;
  errorCode: string | null;
}

/** The address the archive is fetched from, relative to the deployment. */
export function accountExportDownloadPath(id: string): string {
  return `/api/me/data-exports/${id}/download`;
}

/** Only the numbers of a stored `counts` object; anything else is not a count. */
function readCounts(value: unknown): Record<string, number> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const counts: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) counts[key] = count;
  }
  return counts;
}

/**
 * Whether an archive can be handed out at `now`. A row the sweep has not
 * reached yet can be past its expiry: it is answered as expired all the same,
 * so the hour between two sweeps never extends a download.
 */
function isDownloadable(row: Pick<ExportRow, 'status' | 'storageKey' | 'expiresAt'>, now: Date) {
  return (
    row.status === 'READY' &&
    row.storageKey !== null &&
    (row.expiresAt === null || row.expiresAt.getTime() > now.getTime())
  );
}

export function toAccountExport(row: ExportRow, now: Date): AccountExport {
  const expired =
    row.status === 'EXPIRED' ||
    (row.status === 'READY' && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime());
  return {
    id: row.id,
    status: expired ? 'expired' : STATUS_TO_CONTRACT[row.status],
    requestedAt: row.requestedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    byteSize: row.byteSize,
    counts: readCounts(row.counts),
    errorCode: row.errorCode,
    downloadPath: isDownloadable(row, now) ? accountExportDownloadPath(row.id) : null,
  };
}

/**
 * A person's export of their own data (issue #150, ADR-128).
 *
 * The API decides and the worker packs: this service writes the row and the
 * job, answers the status and streams the finished archive, and it does all of
 * it for the caller's own account only. There is no route that names another
 * person, so there is nothing to check about whose export it is beyond the
 * `userId` in every query.
 *
 * A credential confined to pages (ADR-044) or a run confined to one workspace
 * (ADR-071) is refused outright: an export is the whole account, which is
 * exactly what such a credential was made not to reach.
 */
@Injectable()
export class AccountExportService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /**
   * Starts an export, or answers the one already under way.
   *
   * Asking twice while one is pending or running gets the same export back
   * rather than a second job: the person pressed the button again because
   * nothing seemed to happen, not because they want two archives.
   */
  async start(userId: string): Promise<AccountExport> {
    this.refuseConfined();
    const now = new Date();

    const open = await this.prisma.accountExport.findFirst({
      where: { userId, status: { in: ['PENDING', 'RUNNING'] } },
      orderBy: { requestedAt: 'desc' },
      select: EXPORT_SELECT,
    });
    if (open !== null) return toAccountExport(open, now);

    const recent = await this.prisma.accountExport.findMany({
      where: { userId, requestedAt: { gt: new Date(now.getTime() - DAY_MS) } },
      orderBy: { requestedAt: 'asc' },
      select: { requestedAt: true },
    });
    if (recent.length >= ACCOUNT_EXPORT_DAILY_LIMIT) {
      const oldest = recent[0]?.requestedAt ?? now;
      throw new AppError(
        'account_export_limit',
        'Too many personal data exports in the last 24 hours',
        {
          limit: ACCOUNT_EXPORT_DAILY_LIMIT,
          retryAfter: new Date(oldest.getTime() + DAY_MS).toISOString(),
        },
      );
    }

    const correlationId = currentCorrelationId();
    const row = await this.prisma.accountExport.create({
      data: { userId, correlationId },
      select: EXPORT_SELECT,
    });
    await this.queues.enqueue(
      QUEUE_NAMES.accountExport,
      { correlationId, exportId: row.id, userId },
      // The row's id as the job's, so a lost answer and a second press can
      // never put the same export into the queue twice.
      { jobId: row.id },
    );
    this.logger.info('Account export queued', { userId, exportId: row.id });
    return toAccountExport(row, now);
  }

  async list(userId: string): Promise<AccountExportListResponse> {
    this.refuseConfined();
    const now = new Date();
    const [rows, today] = await Promise.all([
      this.prisma.accountExport.findMany({
        where: { userId },
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        take: LIST_LIMIT,
        select: EXPORT_SELECT,
      }),
      this.prisma.accountExport.count({
        where: { userId, requestedAt: { gt: new Date(now.getTime() - DAY_MS) } },
      }),
    ]);
    return {
      exports: rows.map((row) => toAccountExport(row, now)),
      remainingToday: Math.max(0, ACCOUNT_EXPORT_DAILY_LIMIT - today),
    };
  }

  async get(userId: string, exportId: string): Promise<AccountExport> {
    this.refuseConfined();
    return toAccountExport(await this.find(userId, exportId), new Date());
  }

  /** The archive as a stored file, for `sendStoredFile`. */
  async openDownload(
    userId: string,
    exportId: string,
    request: RangeRequest | undefined,
  ): Promise<StoredFileDownload> {
    this.refuseConfined();
    const row = await this.find(userId, exportId);
    const now = new Date();
    if (row.status === 'EXPIRED' || (row.status === 'READY' && !isDownloadable(row, now))) {
      throw new AppError('account_export_expired', 'This export has expired');
    }
    if (row.status !== 'READY' || row.storageKey === null || row.byteSize === null) {
      throw new AppError('account_export_not_ready', 'This export has no archive');
    }
    this.logger.info('Account export downloaded', { userId, exportId });
    return openStoredFile(
      this.storage,
      {
        storageKey: row.storageKey,
        filename: `exocortex-export-${row.requestedAt.toISOString().slice(0, 10)}.zip`,
        mimeType: 'application/zip',
        byteSize: row.byteSize,
      },
      request,
    );
  }

  private async find(userId: string, exportId: string): Promise<ExportRow> {
    // The owner is part of the lookup: somebody else's export does not exist
    // for this caller, which is a different answer from "not yours".
    const row = await this.prisma.accountExport.findFirst({
      where: { id: exportId, userId },
      select: EXPORT_SELECT,
    });
    if (row === null) throw AppError.notFound('Account export');
    return row;
  }

  private refuseConfined(): void {
    if (currentPageScopeRestriction() !== null || currentConfinedWorkspace() !== null) {
      throw new AppError(
        'account_export_confined',
        'A credential confined to pages or to one workspace cannot export the whole account',
      );
    }
  }
}
