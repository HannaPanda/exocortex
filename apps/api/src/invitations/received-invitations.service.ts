import { Inject, Injectable } from '@nestjs/common';

import { type JoinWorkspaceResponse, type ReceivedInvitation } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentPageScopeRestriction } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { PRISMA } from '../platform/platform-tokens';
import { RealtimeService } from '../realtime/realtime.service';

import { normalizeEmail } from './invitations.service';

/**
 * What an account that exists does with an invitation into a workspace
 * (issue #442): see it, accept it or decline it. Issuing one is
 * `InvitationsService`.
 */
@Injectable()
export class ReceivedInvitationsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly outbox: OutboxService,
    private readonly realtime: RealtimeService,
  ) {}

  /** The open invitations addressed to this account, newest first. */
  async list(userId: string): Promise<ReceivedInvitation[]> {
    // Every workspace's name is on this list; a token confined to some pages
    // reads none of them (ADR-044).
    if (currentPageScopeRestriction() !== null) return [];
    const rows = await this.prisma.invitation.findMany({
      where: await this.openFor(userId),
      orderBy: { createdAt: 'desc' },
      include: {
        workspace: { select: { name: true } },
        invitedBy: { select: { name: true, email: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      workspaceName: row.workspace?.name ?? '',
      workspaceRole: row.workspaceRole ?? 'MEMBER',
      invitedByName: row.invitedBy.name,
      invitedByEmail: row.invitedBy.email,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /**
   * Makes the signed-in person a member, with the role the invitation names.
   *
   * Everything that decides is in the `updateMany`: addressed to this account,
   * still open, the workspace still there. An invitation of somebody else is
   * the same `not_found` as one that does not exist. The global role an
   * invitation may carry is for a new account and never reaches this one.
   */
  async accept(input: {
    invitationId: string;
    userId: string;
    credential: ExocortexCredential | undefined;
    correlationId: string;
  }): Promise<JoinWorkspaceResponse> {
    this.refuseToken(input.credential);
    const open = await this.openFor(input.userId);
    const workspaceId = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateManyAndReturn({
        where: { ...open, id: input.invitationId },
        data: { acceptedAt: new Date(), acceptedById: input.userId },
        select: { id: true, workspaceId: true, workspaceRole: true },
      });
      const row = claimed[0];
      if (row === undefined || row.workspaceId === null) throw AppError.notFound('Invitation');
      const role = row.workspaceRole ?? 'MEMBER';
      // A person who became a member some other way meanwhile keeps the role
      // they have: an old invitation neither raises nor lowers it.
      const joined = await tx.workspaceMember.createMany({
        data: { workspaceId: row.workspaceId, userId: input.userId, role },
        skipDuplicates: true,
      });
      if (joined.count > 0) {
        await this.outbox.writeAudit(tx, {
          workspaceId: row.workspaceId,
          actorId: input.userId,
          action: 'workspace.member_joined',
          targetType: 'workspace_member',
          targetId: input.userId,
          correlationId: input.correlationId,
          metadata: { invitationId: row.id, role },
        });
      }
      return row.workspaceId;
    });

    await this.realtime.emit('workspace.updated', workspaceId, input.correlationId, {
      workspace: { id: workspaceId },
    });
    // A connection opened under a page share of this workspace was authorized
    // with less; it is replaced, so the membership holds at once (ADR-029).
    await this.realtime.revoke({
      userId: input.userId,
      workspaceId,
      reason: 'workspace_role_changed',
      correlationId: input.correlationId,
    });
    this.logger.info('Invitation accepted by an existing account', {
      invitationId: input.invitationId,
      userId: input.userId,
      workspaceId,
    });
    return { workspaceId };
  }

  /** Says no. The inviter sees it on the invitation; nothing else changes. */
  async decline(input: {
    invitationId: string;
    userId: string;
    credential: ExocortexCredential | undefined;
  }): Promise<void> {
    this.refuseToken(input.credential);
    const declined = await this.prisma.invitation.updateMany({
      where: { ...(await this.openFor(input.userId)), id: input.invitationId },
      data: { declinedAt: new Date() },
    });
    if (declined.count === 0) throw AppError.notFound('Invitation');
  }

  private refuseToken(credential: ExocortexCredential | undefined): void {
    if (credential !== 'session') {
      throw new AppError(
        'invitation_browser_only',
        'An invitation is accepted or declined by the invited person, signed in at the browser',
      );
    }
  }

  /** What makes an invitation open for this account. The address is read now, not from the session. */
  private async openFor(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true },
    });
    return {
      email: normalizeEmail(user.email),
      workspace: { archivedAt: null },
      acceptedAt: null,
      revokedAt: null,
      declinedAt: null,
      expiresAt: { gt: new Date() },
    };
  }
}
