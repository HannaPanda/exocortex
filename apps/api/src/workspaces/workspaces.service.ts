import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canChangeMemberRole,
  canManageWorkspaceMembers,
  canManageWorkspaceSettings,
  canReadWorkspace,
  canRemoveMember,
  canUpdateWorkspace,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type CreateWorkspaceRequest,
  type ReorderWorkspacesRequest,
  type UpdateWorkspaceRequest,
  type UpdateWorkspaceSettingsRequest,
  type Workspace,
  type WorkspaceDetail,
  type WorkspaceMember,
  type WorkspacePeopleResponse,
  type WorkspaceRole,
  type WorkspaceSettingsResponse,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { confinedMembershipWhere } from '../common/correlation';
import { OutboxService } from '../common/outbox.service';
import { PRISMA } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';
import { RealtimeService } from '../realtime/realtime.service';

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return base.length >= 2 ? base : 'arbeitsbereich';
}

/**
 * Workspace domain service.
 *
 * Workspaces and memberships are Exocortex domain entities; the Better Auth
 * organization plugin is deliberately not used for them, so ownership,
 * invitations and roles stay under application control.
 */
@Injectable()
export class WorkspacesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    private readonly outbox: OutboxService,
    private readonly realtime: RealtimeService,
    private readonly settings: SettingsService,
  ) {}

  async listForUser(userId: string): Promise<Workspace[]> {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId, workspace: { archivedAt: null }, ...confinedMembershipWhere() },
      include: {
        workspace: { include: { _count: { select: { members: true } } } },
      },
      // The person's own order first; never-placed memberships after it,
      // oldest first, which is the order the list had before it could move.
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    });

    return memberships.map((membership) => ({
      id: membership.workspace.id,
      name: membership.workspace.name,
      slug: membership.workspace.slug,
      createdAt: membership.workspace.createdAt.toISOString(),
      updatedAt: membership.workspace.updatedAt.toISOString(),
      role: membership.role,
      memberCount: membership.workspace._count.members,
      isMemory: membership.workspace.isMemory,
    }));
  }

  /**
   * Moves the named workspaces to the top of the caller's list, in that order;
   * the rest keep their relative order behind them. Every membership gets an
   * explicit position afterwards, so the list no longer depends on join dates.
   *
   * Only the caller's own memberships are touched, which is also the whole
   * permission check: an id the caller is no member of is refused as unknown,
   * the same answer a workspace that does not exist gets.
   */
  async reorderForUser(userId: string, request: ReorderWorkspacesRequest): Promise<Workspace[]> {
    const current = await this.listForUser(userId);
    const known = new Set(current.map((workspace) => workspace.id));
    const unknown = request.workspaceIds.find((id) => !known.has(id));
    if (unknown !== undefined) throw AppError.notFound(`Workspace ${unknown}`);

    const named = new Set(request.workspaceIds);
    const order = [
      ...request.workspaceIds,
      ...current.map((workspace) => workspace.id).filter((id) => !named.has(id)),
    ];

    await this.prisma.$transaction(
      order.map((workspaceId, position) =>
        this.prisma.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId, userId } },
          data: { position },
        }),
      ),
    );
    return this.listForUser(userId);
  }

  /** Creates a workspace and makes the creator its OWNER, atomically. */
  async create(userId: string, input: CreateWorkspaceRequest): Promise<Workspace> {
    const desiredSlug = input.slug ?? slugify(input.name);
    const slug = await this.findFreeSlug(desiredSlug);

    const workspace = await this.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: {
          name: input.name,
          slug,
          members: { create: { userId, role: 'OWNER' } },
        },
      });
      return created;
    });

    return {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      role: 'OWNER',
      memberCount: 1,
      isMemory: workspace.isMemory,
    };
  }

  /**
   * The members of a workspace by name only (issue #314), for whoever is a
   * member of it. A guest holding a share is not, and gets no list: the
   * names they see are the ones already standing in the cells of a row.
   */
  async listPeople(workspaceId: string, userId: string): Promise<WorkspacePeopleResponse> {
    await this.access.requireRole(workspaceId, userId);
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId },
      select: { userId: true, user: { select: { name: true } } },
    });
    return {
      members: members
        .map((member) => ({ userId: member.userId, name: member.user.name }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId)),
    };
  }

  async getDetail(workspaceId: string, userId: string): Promise<WorkspaceDetail> {
    const role = await this.access.requireRole(workspaceId, userId);
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        members: {
          include: { user: { select: { id: true, name: true, email: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (workspace === null) throw AppError.notFound('Workspace');

    const members: WorkspaceMember[] = workspace.members.map((member) => ({
      id: member.id,
      userId: member.userId,
      name: member.user.name,
      email: member.user.email,
      role: member.role,
      createdAt: member.createdAt.toISOString(),
    }));

    return {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      role,
      memberCount: members.length,
      isMemory: workspace.isMemory,
      members,
    };
  }

  /**
   * Renames a workspace and/or changes its slug.
   *
   * The two are independent on purpose: unlike `create()`, this never derives
   * `slug` from `name`. The slug appears in URLs and in links people already
   * saved, so a plain rename must not silently move it; changing it is a
   * separate, explicit field the UI warns about.
   */
  async update(input: {
    workspaceId: string;
    actorUserId: string;
    request: UpdateWorkspaceRequest;
    correlationId: string;
  }): Promise<Workspace> {
    const role = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canUpdateWorkspace(role));

    if (input.request.slug !== undefined) {
      const existing = await this.prisma.workspace.findUnique({
        where: { slug: input.request.slug },
        select: { id: true },
      });
      if (existing !== null && existing.id !== input.workspaceId) {
        throw new AppError(
          'workspace_slug_taken',
          'This slug is already used by another workspace',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.update({
        where: { id: input.workspaceId },
        data: {
          ...(input.request.name === undefined ? {} : { name: input.request.name }),
          ...(input.request.slug === undefined ? {} : { slug: input.request.slug }),
          ...(input.request.isMemory === undefined ? {} : { isMemory: input.request.isMemory }),
        },
        include: { _count: { select: { members: true } } },
      });

      await this.outbox.writeAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: 'workspace.renamed',
        targetType: 'workspace',
        targetId: input.workspaceId,
        correlationId: input.correlationId,
        metadata: {
          ...(input.request.name === undefined ? {} : { name: input.request.name }),
          ...(input.request.slug === undefined ? {} : { slug: input.request.slug }),
          ...(input.request.isMemory === undefined
            ? {}
            : { isMemory: String(input.request.isMemory) }),
        },
      });
      await this.outbox.writeEvent(tx, {
        workspaceId: input.workspaceId,
        type: 'workspace.updated',
        payload: { workspace: { id: input.workspaceId } },
        correlationId: input.correlationId,
      });

      return workspace;
    });

    await this.realtime.emit('workspace.updated', input.workspaceId, input.correlationId, {
      workspace: { id: input.workspaceId },
    });

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      role: role as WorkspaceRole,
      memberCount: updated._count.members,
      isMemory: updated.isMemory,
    };
  }

  /** Changes a member's role. Audited, because it is permission-relevant. */
  async changeMemberRole(input: {
    workspaceId: string;
    actorUserId: string;
    targetUserId: string;
    nextRole: WorkspaceRole;
    correlationId: string;
  }): Promise<WorkspaceMember> {
    const actorRole = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canManageWorkspaceMembers(actorRole));

    const target = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: input.workspaceId, userId: input.targetUserId } },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    if (target === null) throw AppError.notFound('Workspace member');

    const ownerCount = await this.access.countOwners(input.workspaceId);
    assertPolicy(canChangeMemberRole(actorRole, target.role, input.nextRole, ownerCount));

    const updated = await this.prisma.$transaction(async (tx) => {
      const member = await tx.workspaceMember.update({
        where: { id: target.id },
        data: { role: input.nextRole },
        include: { user: { select: { id: true, name: true, email: true } } },
      });
      await this.outbox.writeAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: 'workspace.member_role_changed',
        targetType: 'workspace_member',
        targetId: member.id,
        correlationId: input.correlationId,
        metadata: { previousRole: target.role, nextRole: input.nextRole },
      });
      await this.outbox.writeEvent(tx, {
        workspaceId: input.workspaceId,
        type: 'workspace.updated',
        payload: { workspace: { id: input.workspaceId } },
        correlationId: input.correlationId,
      });
      return member;
    });

    await this.realtime.emit('workspace.updated', input.workspaceId, input.correlationId, {
      workspace: { id: input.workspaceId },
    });
    // The new role decides what the *next* connection may do; the ones that are
    // already open were authorized under the old one and are replaced (#62).
    await this.realtime.revoke({
      userId: input.targetUserId,
      workspaceId: input.workspaceId,
      reason: 'workspace_role_changed',
      correlationId: input.correlationId,
    });

    return {
      id: updated.id,
      userId: updated.userId,
      name: updated.user.name,
      email: updated.user.email,
      role: updated.role,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  /**
   * Removes a member from a workspace.
   *
   * The counterpart to inviting somebody, and the reason issue #62 exists: until
   * now the only way to take access away was to change a role, so "this person
   * should not be in here any more" had no answer at all. The membership row is
   * the whole of the access, so deleting it is the whole of the removal -- what
   * they wrote stays, authored by them, exactly as it would if they had left.
   */
  async removeMember(input: {
    workspaceId: string;
    actorUserId: string;
    targetUserId: string;
    correlationId: string;
  }): Promise<void> {
    const actorRole = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canManageWorkspaceMembers(actorRole));

    const target = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: input.workspaceId, userId: input.targetUserId } },
      select: { id: true, role: true },
    });
    if (target === null) throw AppError.notFound('Workspace member');

    const ownerCount = await this.access.countOwners(input.workspaceId);
    assertPolicy(
      canRemoveMember(actorRole, target.role, input.actorUserId === input.targetUserId, ownerCount),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.delete({ where: { id: target.id } });
      // The boxes they pinned to this workspace's start page (issue #432)
      // go with it: there is no start page left to show them on, and no
      // route that could still remove them.
      await tx.overviewPin.deleteMany({
        where: { workspaceId: input.workspaceId, userId: input.targetUserId },
      });
      await this.outbox.writeAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: 'workspace.member_removed',
        targetType: 'workspace_member',
        targetId: target.id,
        correlationId: input.correlationId,
        metadata: { removedUserId: input.targetUserId, previousRole: target.role },
      });
      await this.outbox.writeEvent(tx, {
        workspaceId: input.workspaceId,
        type: 'workspace.updated',
        payload: { workspace: { id: input.workspaceId } },
        correlationId: input.correlationId,
      });
    });

    await this.realtime.emit('workspace.updated', input.workspaceId, input.correlationId, {
      workspace: { id: input.workspaceId },
    });
    // Without this the removed member keeps every socket they had open: the
    // workspace room keeps delivering events, and a writable editor session
    // keeps writing.
    await this.realtime.revoke({
      userId: input.targetUserId,
      workspaceId: input.workspaceId,
      reason: 'workspace_membership_removed',
      correlationId: input.correlationId,
    });
  }

  private async findFreeSlug(desired: string): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const candidate = attempt === 0 ? desired : `${desired}-${attempt + 1}`;
      const existing = await this.prisma.workspace.findUnique({
        where: { slug: candidate },
        select: { id: true },
      });
      if (existing === null) return candidate;
    }
    throw AppError.conflict('Could not derive a free workspace slug');
  }

  /**
   * This workspace's runtime configuration (issue #52, ADR-023).
   *
   * Readable by every member, not only by an administrator: what prompt and
   * what model a workspace runs under is not a secret from the people working
   * in it, and hiding it would make the AI behave differently here than
   * elsewhere with nothing on screen to explain why. Changing it is the
   * administrator's job, and that is a separate policy.
   */
  async getSettings(workspaceId: string, userId: string): Promise<WorkspaceSettingsResponse> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));
    const resolved = await this.settings.forWorkspace(workspaceId);
    return {
      ...resolved,
      editableKeys: [...this.settings.editableKeys()],
      adminHeldKeys: [...this.settings.adminHeldKeys()],
    };
  }

  async updateSettings(input: {
    workspaceId: string;
    actorUserId: string;
    request: UpdateWorkspaceSettingsRequest;
  }): Promise<WorkspaceSettingsResponse> {
    const role = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canManageWorkspaceSettings(role));
    const resolved = await this.settings.updateForWorkspace({
      workspaceId: input.workspaceId,
      patch: input.request,
      actorId: input.actorUserId,
    });
    return {
      ...resolved,
      editableKeys: [...this.settings.editableKeys()],
      adminHeldKeys: [...this.settings.adminHeldKeys()],
    };
  }
}
