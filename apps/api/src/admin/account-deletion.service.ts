import { Inject, Injectable } from '@nestjs/common';

import {
  ACCOUNT_DELETION_FRESH_SESSION_MINUTES,
  ACCOUNT_DELETION_GRACE_DAYS,
  type AccountDeletion,
  type AccountDeletionListResponse,
  type AccountDeletionPreview,
  type AccountDeletionStatus,
  type AccountDeletionStep,
  accountDeletionStepSchema,
  type AccountDeletionWorkspace,
  DELETED_ACCOUNT_USER_ID,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import {
  type AccountDeletionStatus as AccountDeletionStatusRow,
  classifyAccountWorkspaces,
  lockAccountCredentials,
  Prisma,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { AuthService } from '../auth/auth.service';
import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { RealtimeService } from '../realtime/realtime.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 100;

/** The deletions that are still open: waiting, running, blocked or failed. */
export const OPEN_DELETION_STATUSES: AccountDeletionStatusRow[] = [
  'SCHEDULED',
  'RUNNING',
  'BLOCKED',
  'FAILED',
];

const STATUS_TO_CONTRACT: Record<AccountDeletionStatusRow, AccountDeletionStatus> = {
  SCHEDULED: 'scheduled',
  RUNNING: 'running',
  BLOCKED: 'blocked',
  FAILED: 'failed',
  DONE: 'done',
  CANCELLED: 'cancelled',
};

interface AccountIdentity {
  id: string;
  name: string;
  email: string;
  role: string;
}

/** What the API needs to say about a deletion row. */
type DeletionRow = Prisma.AccountDeletionGetPayload<object>;

function workspacesOf(detail: Prisma.JsonValue | null): AccountDeletionWorkspace[] {
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) return [];
  const list = detail.workspaces;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const { id, name } = entry;
    return typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : [];
  });
}

function countsOf(value: Prisma.JsonValue | null): Record<string, number> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const counts: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) counts[key] = count;
  }
  return counts;
}

function accountOnly(user: AccountIdentity): { name: string; email: string } {
  return { name: user.name, email: user.email };
}

export function toAccountDeletion(
  row: DeletionRow,
  account: { name: string; email: string } | null,
): AccountDeletion {
  return {
    id: row.id,
    userId: row.userId,
    origin: row.origin === 'SELF' ? 'self' : 'admin',
    requestedById: row.requestedById,
    status: STATUS_TO_CONTRACT[row.status],
    requestedAt: row.requestedAt.toISOString(),
    scheduledFor: row.scheduledFor.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    completedSteps: row.completedSteps.flatMap((step): AccountDeletionStep[] => {
      const parsed = accountDeletionStepSchema.safeParse(step);
      return parsed.success ? [parsed.data] : [];
    }),
    attempts: row.attempts,
    errorCode: row.errorCode,
    blockingWorkspaces: workspacesOf(row.errorDetail),
    counts: countsOf(row.counts),
    account,
  };
}

/**
 * Deleting an account (issue #150 stage 2, ADR-131): the request, the grace
 * period and taking it back. The deleting itself is the worker's
 * `account-deletion` job.
 *
 * A request locks the account in the same transaction that writes the row:
 * the account is disabled, every session and OAuth token row goes and every
 * API token is revoked, and open connections are told through the
 * revocation channel (ADR-029). From then on nobody signs in to it, including
 * the person: taking a deletion back is an admin's act, never a sign-in's.
 */
@Injectable()
export class AccountDeletionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly realtime: RealtimeService,
    private readonly passwords: AuthService,
  ) {}

  /** What deleting `userId` would do, read without changing anything. */
  async preview(userId: string): Promise<AccountDeletionPreview> {
    const user = await this.findAccount(userId);
    const [workspaces, credential, pending, lastAdmin] = await Promise.all([
      classifyAccountWorkspaces(this.prisma, userId),
      this.prisma.account.count({
        where: { userId, providerId: 'credential', password: { not: null } },
      }),
      this.openDeletion(userId),
      this.isLastAdmin(user),
    ]);

    const deletedWorkspaces = await Promise.all(
      workspaces.sole.map(async (workspace) => ({
        id: workspace.id,
        name: workspace.name,
        isMemory: workspace.isMemory,
        pageCount: await this.prisma.document.count({ where: { workspaceId: workspace.id } }),
      })),
    );
    const keptWorkspaces = await Promise.all(
      workspaces.shared.map(async (workspace) => ({
        id: workspace.id,
        name: workspace.name,
        memberCount: workspace.memberCount,
        authoredPageCount: await this.prisma.document.count({
          where: { workspaceId: workspace.id, createdById: userId },
        }),
      })),
    );
    const blockingWorkspaces = workspaces.blocking.map(({ id, name }) => ({ id, name }));

    return {
      userId,
      graceDays: ACCOUNT_DELETION_GRACE_DAYS,
      deletedWorkspaces,
      keptWorkspaces,
      blockingWorkspaces,
      lastAdmin,
      hasPassword: credential > 0,
      pending: pending === null ? null : toAccountDeletion(pending, accountOnly(user)),
      allowed: !lastAdmin && blockingWorkspaces.length === 0 && pending === null,
    };
  }

  /**
   * The person deletes their own account, from the browser only.
   *
   * A bearer token cannot, an agent's or a run's: deleting an account is the
   * one decision no credential makes on a person's behalf. The confirmation
   * is the password when the account has one, otherwise a sign-in younger
   * than `ACCOUNT_DELETION_FRESH_SESSION_MINUTES`.
   */
  async requestOwn(input: {
    userId: string;
    sessionId: string;
    credential: ExocortexCredential | undefined;
    headers: Record<string, string | string[] | undefined>;
    password: string | undefined;
  }): Promise<AccountDeletion> {
    if (input.credential !== 'session') {
      throw new AppError(
        'account_deletion_browser_only',
        'An account is deleted by its owner at the browser, never with a token',
      );
    }
    const user = await this.findAccount(input.userId);
    if ((await this.openDeletion(input.userId)) !== null) {
      throw new AppError('account_deletion_pending', 'A deletion is already waiting');
    }

    const hasPassword =
      (await this.prisma.account.count({
        where: { userId: input.userId, providerId: 'credential', password: { not: null } },
      })) > 0;
    if (hasPassword) {
      const ok =
        input.password !== undefined &&
        (await this.passwords.verifyPassword(input.headers, input.password));
      if (!ok) {
        throw new AppError('account_deletion_password_invalid', 'The password is not correct');
      }
    } else {
      const session = await this.prisma.session.findUnique({
        where: { id: input.sessionId },
        select: { createdAt: true },
      });
      const freshSince = Date.now() - ACCOUNT_DELETION_FRESH_SESSION_MINUTES * 60_000;
      if (session === null || session.createdAt.getTime() < freshSince) {
        throw new AppError(
          'account_deletion_reauth_required',
          'Sign in again to confirm deleting this account',
        );
      }
    }

    await this.assertDeletable(user);
    return this.schedule({
      userId: input.userId,
      origin: 'SELF',
      requestedById: input.userId,
      immediate: false,
      account: accountOnly(user),
    });
  }

  /**
   * An admin deletes somebody else's account. Asked again for an account whose
   * deletion is waiting, blocked or failed, it schedules that one once more;
   * `immediate` makes it due now.
   */
  async requestForUser(input: {
    userId: string;
    actorId: string;
    immediate: boolean;
    credential: ExocortexCredential | undefined;
  }): Promise<AccountDeletion> {
    if (input.credential === 'service_token') {
      throw new AppError(
        'account_deletion_browser_only',
        'A run of the built-in AI never deletes an account',
      );
    }
    if (input.userId === input.actorId) {
      throw AppError.validation('Delete your own account in your settings, under "Meine Daten"');
    }
    const user = await this.findAccount(input.userId);

    const open = await this.openDeletion(input.userId);
    if (open !== null) return this.reschedule(open, accountOnly(user), input.immediate);

    await this.assertDeletable(user);
    return this.schedule({
      userId: input.userId,
      origin: 'ADMIN',
      requestedById: input.actorId,
      immediate: input.immediate,
      account: accountOnly(user),
    });
  }

  /**
   * Takes a deletion back while nothing has been deleted yet. The account is
   * switched back on (or stays off, if an admin had switched it off before
   * the request), but its sessions and tokens stay gone: the person signs in
   * again and makes new tokens.
   */
  async cancel(input: { deletionId: string; actorId: string }): Promise<AccountDeletion> {
    const row = await this.prisma.accountDeletion.findUnique({ where: { id: input.deletionId } });
    if (row === null) throw AppError.notFound('Account deletion');
    const cancellable =
      (row.status === 'SCHEDULED' || row.status === 'BLOCKED' || row.status === 'FAILED') &&
      row.completedSteps.every((step) => step === 'lock');
    if (!cancellable) {
      throw new AppError(
        'account_deletion_not_cancellable',
        'This deletion has started removing data or is finished',
      );
    }
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional, so a worker that claimed the row a moment ago wins.
      const claimed = await tx.accountDeletion.updateMany({
        where: { id: row.id, status: { in: ['SCHEDULED', 'BLOCKED', 'FAILED'] } },
        data: { status: 'CANCELLED', cancelledAt: now, cancelledById: input.actorId },
      });
      if (claimed.count === 0) {
        throw new AppError('account_deletion_not_cancellable', 'This deletion is running');
      }
      await tx.user.updateMany({
        where: { id: row.userId },
        data: { disabledAt: row.previousDisabledAt },
      });
      return tx.accountDeletion.findUniqueOrThrow({ where: { id: row.id } });
    });
    this.logger.info('Account deletion cancelled', {
      deletionId: row.id,
      userId: row.userId,
      actorId: input.actorId,
    });
    return toAccountDeletion(updated, await this.accountOf(row.userId));
  }

  /** Every deletion, newest first, with name and address while the account exists. */
  async list(): Promise<AccountDeletionListResponse> {
    const rows = await this.prisma.accountDeletion.findMany({
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      take: LIST_LIMIT,
    });
    const accounts = await this.prisma.user.findMany({
      where: { id: { in: rows.map((row) => row.userId) } },
      select: { id: true, name: true, email: true },
    });
    const byId = new Map(accounts.map((account) => [account.id, account]));
    return {
      deletions: rows.map((row) => {
        const account = byId.get(row.userId);
        return toAccountDeletion(
          row,
          account === undefined ? null : { name: account.name, email: account.email },
        );
      }),
    };
  }

  private async findAccount(userId: string): Promise<AccountIdentity> {
    if (userId === DELETED_ACCOUNT_USER_ID) throw AppError.notFound('User');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true },
    });
    if (user === null) throw AppError.notFound('User');
    return user;
  }

  private async accountOf(userId: string): Promise<{ name: string; email: string } | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    });
  }

  private openDeletion(userId: string): Promise<DeletionRow | null> {
    return this.prisma.accountDeletion.findFirst({
      where: { userId, status: { in: OPEN_DELETION_STATUSES } },
    });
  }

  /** The last active admin cannot go: nobody would be left to run the deployment. */
  private async isLastAdmin(user: AccountIdentity): Promise<boolean> {
    if (user.role !== 'ADMIN') return false;
    const others = await this.prisma.user.count({
      where: { role: 'ADMIN', disabledAt: null, id: { not: user.id } },
    });
    return others === 0;
  }

  private async assertDeletable(user: AccountIdentity): Promise<void> {
    if (await this.isLastAdmin(user)) {
      throw new AppError(
        'account_deletion_last_admin',
        'The last active admin of this deployment cannot be deleted',
      );
    }
    const { blocking } = await classifyAccountWorkspaces(this.prisma, user.id);
    if (blocking.length > 0) {
      throw new AppError(
        'account_deletion_sole_owner',
        'Transfer ownership of these workspaces before deleting the account',
        { workspaces: blocking.map(({ id, name }) => ({ id, name })) },
      );
    }
  }

  private async schedule(input: {
    userId: string;
    origin: 'SELF' | 'ADMIN';
    requestedById: string;
    immediate: boolean;
    account: { name: string; email: string };
  }): Promise<AccountDeletion> {
    const now = new Date();
    const correlationId = currentCorrelationId();
    let row: DeletionRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const lock = await lockAccountCredentials(tx, input.userId, now);
        return tx.accountDeletion.create({
          data: {
            userId: input.userId,
            origin: input.origin,
            requestedById: input.requestedById,
            scheduledFor: input.immediate
              ? now
              : new Date(now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS),
            previousDisabledAt: lock.previousDisabledAt,
            completedSteps: [],
            correlationId,
          },
        });
      });
    } catch (error) {
      // The partial unique index: a second request raced the first.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('account_deletion_pending', 'A deletion is already waiting');
      }
      throw error;
    }

    await this.realtime.revoke({
      userId: input.userId,
      workspaceId: null,
      reason: 'account_disabled',
      correlationId,
    });
    if (input.immediate) await this.enqueue(row.id, correlationId);
    this.logger.info('Account deletion scheduled', {
      deletionId: row.id,
      userId: input.userId,
      origin: input.origin,
      requestedById: input.requestedById,
      scheduledFor: row.scheduledFor.toISOString(),
    });
    return toAccountDeletion(row, input.account);
  }

  private async reschedule(
    row: DeletionRow,
    account: { name: string; email: string },
    immediate: boolean,
  ): Promise<AccountDeletion> {
    if (row.status === 'RUNNING') return toAccountDeletion(row, account);
    const now = new Date();
    const updated = await this.prisma.accountDeletion.update({
      where: { id: row.id },
      data: {
        status: 'SCHEDULED',
        attempts: 0,
        errorCode: null,
        errorDetail: Prisma.DbNull,
        leaseUntil: null,
        ...(immediate && row.scheduledFor.getTime() > now.getTime() ? { scheduledFor: now } : {}),
      },
    });
    if (updated.scheduledFor.getTime() <= now.getTime()) {
      await this.enqueue(updated.id, currentCorrelationId());
    }
    this.logger.info('Account deletion rescheduled', { deletionId: row.id, immediate });
    return toAccountDeletion(updated, account);
  }

  private async enqueue(deletionId: string, correlationId: string): Promise<void> {
    await this.queues.enqueue(QUEUE_NAMES.accountDeletion, { correlationId, deletionId });
  }
}
