import { Inject, Injectable } from '@nestjs/common';

import { APP_ATTESTATION_DEBUG_PACKAGE } from '@exocortex/auth';
import {
  ADMIN_USER_RECENT_DAYS,
  type AdminOverviewResponse,
  type AdminUser,
  type AdminUserListQuery,
  type AdminUserListResponse,
  type AdminUserSort,
  DELETED_ACCOUNT_USER_ID,
  SETTING_BROWSER_ONLY,
  type SettingsResponse,
  type SortOrder,
  type UpdateSettingsRequest,
  type UserRole,
} from '@exocortex/contracts';
import {
  type Prisma,
  type PrismaClient,
  revokeAppDevices,
  type UserRole as UserRolePrisma,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';
import { RealtimeService } from '../realtime/realtime.service';

import { OPEN_DELETION_STATUSES } from './account-deletion.service';

const USER_ROLE_TO_CONTRACT: Record<UserRolePrisma, UserRole> = { USER: 'user', ADMIN: 'admin' };
const USER_ROLE_TO_PRISMA: Record<UserRole, UserRolePrisma> = { user: 'USER', admin: 'ADMIN' };

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

interface UserWithCounts {
  id: string;
  email: string;
  name: string;
  role: UserRolePrisma;
  emailVerified: boolean;
  disabledAt: Date | null;
  createdAt: Date;
  _count: {
    memberships: number;
    createdDocuments: number;
    updatedDocuments: number;
    comments: number;
    createdAttachments: number;
  };
  sessions: { createdAt: Date }[];
}

const OPEN_STATUS_TO_CONTRACT = {
  SCHEDULED: 'scheduled',
  RUNNING: 'running',
  BLOCKED: 'blocked',
  FAILED: 'failed',
} as const;

interface OpenDeletion {
  id: string;
  status: keyof typeof OPEN_STATUS_TO_CONTRACT;
  scheduledFor: Date;
}
type OpenDeletions = Map<string, OpenDeletion>;

function pendingDeletionOf(open: OpenDeletion | undefined): AdminUser['pendingDeletion'] {
  if (open === undefined) return null;
  return {
    id: open.id,
    status: OPEN_STATUS_TO_CONTRACT[open.status],
    scheduledFor: open.scheduledFor.toISOString(),
  };
}

function toAdminUser(user: UserWithCounts, openDeletions: OpenDeletions = new Map()): AdminUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: USER_ROLE_TO_CONTRACT[user.role],
    emailVerified: user.emailVerified,
    workspaceCount: user._count.memberships,
    createdAt: user.createdAt.toISOString(),
    lastSessionAt: user.sessions[0]?.createdAt.toISOString() ?? null,
    disabledAt: user.disabledAt?.toISOString() ?? null,
    hasAuthoredContent: hasAuthoredContent(user._count),
    pendingDeletion: pendingDeletionOf(openDeletions.get(user.id)),
  };
}

/**
 * Whether anything still names this account as its author: the relations
 * whose foreign key to `user` is required. Informational since issue #150
 * stage 2, when deleting such an account reassigns them to the placeholder
 * (ADR-131) instead of being refused.
 */
function hasAuthoredContent(counts: UserWithCounts['_count']): boolean {
  return (
    counts.createdDocuments > 0 ||
    counts.updatedDocuments > 0 ||
    counts.comments > 0 ||
    counts.createdAttachments > 0
  );
}

const USER_WITH_COUNTS_INCLUDE = {
  _count: {
    select: {
      memberships: true,
      createdDocuments: true,
      updatedDocuments: true,
      comments: true,
      createdAttachments: true,
    },
  },
  sessions: { orderBy: { createdAt: 'desc' as const }, take: 1, select: { createdAt: true } },
};

/** The filters of the account list as one Prisma predicate. `now` is passed so a test can pin it. */
export function userListWhere(
  query: Pick<AdminUserListQuery, 'q' | 'role' | 'status' | 'activity'>,
  now: Date,
): Prisma.UserWhereInput {
  // The placeholder that deleted authors' content points at is not an account
  // anybody administers (ADR-131).
  const and: Prisma.UserWhereInput[] = [{ id: { not: DELETED_ACCOUNT_USER_ID } }];
  if (query.q !== undefined && query.q !== '') {
    and.push({
      OR: [
        { name: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
      ],
    });
  }
  if (query.role !== undefined) and.push({ role: USER_ROLE_TO_PRISMA[query.role] });
  if (query.status === 'active') and.push({ disabledAt: null });
  if (query.status === 'disabled') and.push({ disabledAt: { not: null } });
  if (query.activity !== undefined) {
    const since = new Date(now.getTime() - ADMIN_USER_RECENT_DAYS * TWENTY_FOUR_HOURS_MS);
    if (query.activity === 'recent') {
      and.push({ sessions: { some: { createdAt: { gte: since } } } });
    } else if (query.activity === 'stale') {
      and.push({ sessions: { some: {} } }, { sessions: { none: { createdAt: { gte: since } } } });
    } else {
      and.push({ sessions: { none: {} } });
    }
  }
  return { AND: and };
}

function userListOrderBy(
  sort: Exclude<AdminUserSort, 'lastSessionAt'>,
  order: SortOrder,
): Prisma.UserOrderByWithRelationInput {
  switch (sort) {
    case 'name':
      return { name: order };
    case 'email':
      return { email: order };
    case 'workspaceCount':
      return { memberships: { _count: order } };
    case 'createdAt':
      return { createdAt: order };
  }
}

/**
 * Deployment-wide administration: the overview dashboard, user role
 * management, and settings pass-through. Every route this backs is guarded by
 * `@AdminOnly()` on `AdminController`.
 */
@Injectable()
export class AdminService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly settingsService: SettingsService,
    private readonly realtime: RealtimeService,
  ) {}

  async overview(): Promise<AdminOverviewResponse> {
    const since = new Date(Date.now() - TWENTY_FOUR_HOURS_MS);

    const [
      userCount,
      adminCount,
      workspaceCount,
      documentCount,
      attachmentCount,
      aiRunsLast24h,
      aiModelCount,
      enabledAiModelCount,
      apiTokenCount,
      costRows,
    ] = await this.prisma.$transaction([
      this.prisma.user.count({ where: { id: { not: DELETED_ACCOUNT_USER_ID } } }),
      this.prisma.user.count({ where: { role: 'ADMIN' } }),
      this.prisma.workspace.count({ where: { archivedAt: null } }),
      this.prisma.document.count({ where: { archivedAt: null } }),
      this.prisma.attachment.count({ where: { deletedAt: null } }),
      this.prisma.aiRun.count({ where: { createdAt: { gte: since } } }),
      this.prisma.aiModel.count(),
      this.prisma.aiModel.count({ where: { enabled: true } }),
      this.prisma.apiToken.count({ where: { revokedAt: null } }),
      // Prisma cannot express "sum a JSON field cast to bigint" without a raw
      // query; this is intentionally the only line of raw SQL in this method.
      this.prisma.$queryRaw<{ total: bigint | null }[]>`
        SELECT COALESCE(SUM((usage->>'providerCostMicroUsd')::bigint), 0) AS total
        FROM ai_run
        WHERE "createdAt" >= ${since}
      `,
    ]);

    return {
      userCount,
      adminCount,
      workspaceCount,
      documentCount,
      attachmentCount,
      aiRunsLast24h,
      aiCostLast24hMicroUsd: Number(costRows[0]?.total ?? 0n),
      aiModelCount,
      enabledAiModelCount,
      apiTokenCount,
    };
  }

  /**
   * The settings plus the stored rows that had to be ignored. The admin area is
   * the one place where a dropped row has to be visible (issue #27), so both
   * halves travel together rather than needing a second request.
   */
  async getSettings(): Promise<SettingsResponse> {
    const settings = await this.settingsService.get();
    return { settings, invalidKeys: await this.settingsService.invalidKeys() };
  }

  async updateSettings(
    patch: UpdateSettingsRequest,
    actorId: string,
    credential: ExocortexCredential | undefined,
  ): Promise<SettingsResponse> {
    // A few keys widen what may decide in a person's name (issue #438): only
    // an admin at the browser changes them, never a token of any scope.
    const browserOnly = Object.keys(patch).filter((key) =>
      (SETTING_BROWSER_ONLY as readonly string[]).includes(key),
    );
    if (browserOnly.length > 0 && credential !== 'session') {
      throw new AppError(
        'setting_browser_only',
        'These settings are changed by an admin signed in at the browser, never with a token',
        { keys: browserOnly },
      );
    }
    const before = await this.settingsService.get();
    const settings = await this.settingsService.update({ patch, actorId });
    if (before['apps.debugAttestationAllowed'] && !settings['apps.debugAttestationAllowed']) {
      // The switch let debug builds hold keys; off, none of them decides again.
      const removed = await this.prisma.appDeviceKey.deleteMany({
        where: { packageName: APP_ATTESTATION_DEBUG_PACKAGE },
      });
      this.logger.info('Development switch for app keys off; debug keys removed', {
        actorId,
        removed: removed.count,
      });
    }
    // Read after the write: a save that corrected a bad row must not answer with
    // the list from before it.
    return { settings, invalidKeys: await this.settingsService.invalidKeys() };
  }

  /**
   * The account list, filtered, sorted and paged on the server (issue #176).
   *
   * Every order ends on the id, so two accounts created in the same
   * millisecond cannot swap places between two pages. "Last active" is the one
   * column Prisma cannot order by, since it is the newest row of a relation:
   * it is ranked here from one grouped query over the matching accounts, with
   * the accounts that have no session last in both directions.
   */
  async listUsers(query: AdminUserListQuery): Promise<AdminUserListResponse> {
    const where = userListWhere(query, new Date());
    const total = await this.prisma.user.count({ where });

    if (query.sort === 'lastSessionAt') {
      const pageIds = await this.userIdsByLastSession(where, query);
      const rows = await this.prisma.user.findMany({
        where: { id: { in: pageIds } },
        include: USER_WITH_COUNTS_INCLUDE,
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const open = await this.openDeletionsOf(pageIds);
      const users = pageIds.flatMap((id) => {
        const row = byId.get(id);
        return row === undefined ? [] : [toAdminUser(row, open)];
      });
      return { users, total };
    }

    const users = await this.prisma.user.findMany({
      where,
      orderBy: [userListOrderBy(query.sort, query.order), { id: 'asc' }],
      skip: query.offset,
      take: query.limit,
      include: USER_WITH_COUNTS_INCLUDE,
    });
    const open = await this.openDeletionsOf(users.map((user) => user.id));
    return { users: users.map((user) => toAdminUser(user, open)), total };
  }

  /** The open account deletion of each account on the page (issue #150, ADR-131). */
  private async openDeletionsOf(userIds: string[]): Promise<OpenDeletions> {
    const rows = await this.prisma.accountDeletion.findMany({
      where: { userId: { in: userIds }, status: { in: OPEN_DELETION_STATUSES } },
      select: { id: true, userId: true, status: true, scheduledFor: true },
    });
    const open: OpenDeletions = new Map();
    for (const row of rows) {
      if (row.status in OPEN_STATUS_TO_CONTRACT) {
        open.set(row.userId, {
          id: row.id,
          status: row.status as keyof typeof OPEN_STATUS_TO_CONTRACT,
          scheduledFor: row.scheduledFor,
        });
      }
    }
    return open;
  }

  private async userIdsByLastSession(
    where: Prisma.UserWhereInput,
    query: AdminUserListQuery,
  ): Promise<string[]> {
    const ids = (await this.prisma.user.findMany({ where, select: { id: true } })).map(
      (row) => row.id,
    );
    const latest = await this.prisma.session.groupBy({
      by: ['userId'],
      where: { userId: { in: ids } },
      _max: { createdAt: true },
    });
    const lastSeen = new Map(
      latest.map((row) => [row.userId, row._max.createdAt?.getTime() ?? null]),
    );
    const direction = query.order === 'asc' ? 1 : -1;
    return ids
      .toSorted((a, b) => {
        const left = lastSeen.get(a) ?? null;
        const right = lastSeen.get(b) ?? null;
        if (left === null || right === null) {
          if (left === right) return a.localeCompare(b);
          return left === null ? 1 : -1;
        }
        return left === right ? a.localeCompare(b) : (left - right) * direction;
      })
      .slice(query.offset, query.offset + query.limit);
  }

  /**
   * Changes a user's global role. Guarded against two lock-out scenarios: an
   * admin can never change their own global role through this endpoint (the
   * only realistic self-change is a demotion, and a locked-out sole admin
   * cannot self-repair), and the last remaining ADMIN can never be demoted.
   */
  async updateUserRole(userId: string, role: UserRole, actorId: string): Promise<AdminUser> {
    if (userId === actorId) {
      throw AppError.validation('You cannot change your own global role');
    }

    const target = await this.prisma.user.findUnique({ where: { id: userId } });
    if (target === null) throw AppError.notFound('User');

    const nextRole = USER_ROLE_TO_PRISMA[role];
    if (target.role === 'ADMIN' && nextRole !== 'ADMIN') {
      const adminCount = await this.prisma.user.count({ where: { role: 'ADMIN' } });
      if (adminCount <= 1) {
        throw new AppError('conflict', 'The last global admin cannot be demoted');
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { role: nextRole },
      include: USER_WITH_COUNTS_INCLUDE,
    });

    this.logger.info('User global role changed', { actorId, userId, nextRole: role });
    return toAdminUser(updated);
  }

  /**
   * Switches an account off, or back on.
   *
   * Disabling is not a flag somebody has to remember to check on every request.
   * It takes effect by removing what the account can act with: every session row
   * and every API token goes, and `packages/auth`'s session-creation hook refuses
   * to make a new one while `disabledAt` is set. So there is no window in which a
   * disabled account still holds a working credential, and no per-request lookup
   * on the hot path either.
   *
   * The same two lock-out guards as `updateUserRole`: not yourself, and not the
   * last remaining admin.
   */
  async setUserDisabled(input: {
    userId: string;
    disabled: boolean;
    actorId: string;
  }): Promise<AdminUser> {
    if (input.userId === input.actorId) {
      throw AppError.validation('You cannot disable your own account');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, role: true, disabledAt: true },
    });
    if (target === null) throw AppError.notFound('User');

    // Switching an account back on that is waiting to be deleted would leave a
    // working account with a deletion due: the deletion is taken back with
    // its own action, which restores the account (ADR-131).
    if (!input.disabled) {
      const open = await this.prisma.accountDeletion.count({
        where: { userId: input.userId, status: { in: OPEN_DELETION_STATUSES } },
      });
      if (open > 0) {
        throw new AppError(
          'account_deletion_pending',
          'This account is waiting to be deleted; cancel the deletion instead',
        );
      }
    }

    if (input.disabled && target.role === 'ADMIN') {
      const activeAdmins = await this.prisma.user.count({
        where: { role: 'ADMIN', disabledAt: null },
      });
      if (activeAdmins <= 1) {
        throw AppError.conflict('The last global admin cannot be disabled');
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: input.userId },
        data: { disabledAt: input.disabled ? new Date() : null },
        include: USER_WITH_COUNTS_INCLUDE,
      });

      if (input.disabled) {
        // Both credential kinds at once. A session cookie stops working because
        // the row it points at is gone; a bearer token because it is marked
        // revoked, which `SessionGuard` already refuses.
        await tx.session.deleteMany({ where: { userId: input.userId } });
        await tx.apiToken.updateMany({
          where: { userId: input.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        // An OAuth connector renews itself, so a switched-off account must
        // lose its refresh grants too, or ChatGPT keeps working indefinitely.
        // The access token it holds right now is a signed JWT with no row to
        // delete; `verifyMcpAccessToken` reads `disabledAt` on every use, which
        // is what makes the switch take effect immediately rather than in an
        // hour.
        await tx.oauthAccessToken.deleteMany({ where: { userId: input.userId } });
        await tx.oauthRefreshToken.deleteMany({ where: { userId: input.userId } });
        // A signed-in app (issue #434) renews itself the same way.
        await revokeAppDevices(tx, {
          userId: input.userId,
          reason: 'account_locked',
          now: new Date(),
        });
      }

      return user;
    });

    if (input.disabled) {
      // Deleting the credentials stops every new request, but a WebSocket that
      // was authenticated an hour ago has no credential left to lose: it has to
      // be told (issue #62). Re-enabling publishes nothing -- a regained right
      // takes effect when the account signs in again, never by seeping into a
      // connection that outlived the switch-off.
      await this.realtime.revoke({
        userId: input.userId,
        workspaceId: null,
        reason: 'account_disabled',
        correlationId: 'admin-user-disabled',
      });
    }

    this.logger.info(input.disabled ? 'User disabled' : 'User re-enabled', {
      actorId: input.actorId,
      userId: input.userId,
    });
    return toAdminUser(updated, await this.openDeletionsOf([input.userId]));
  }
}
