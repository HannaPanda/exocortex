import { Inject, Injectable } from '@nestjs/common';

import { hashInvitationToken } from '@exocortex/auth';
import { type JoinWorkspaceResponse, type ReceivedInvitation } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentConfinedWorkspace, currentPageScopeRestriction } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { PRISMA } from '../platform/platform-tokens';
import { RealtimeService } from '../realtime/realtime.service';

import { normalizeEmail, STILL_OPEN } from './invitations.service';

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
    // Every row names a workspace the person is not in. A token confined to
    // some pages (ADR-044) and a run confined to its workspace (ADR-071) read
    // none of them.
    if (currentPageScopeRestriction() !== null || currentConfinedWorkspace() !== null) return [];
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
   * Everything that decides is in the `updateMany`: the token from the mail,
   * addressed to this account, still open, the workspace still there. The
   * address alone is not enough: an account made from a link its inviter
   * handed over never proved the mailbox. An invitation of somebody else is
   * the same `not_found` as one that does not exist. The global role an
   * invitation may carry is for a new account and never reaches this one.
   */
  async accept(input: {
    token: string;
    userId: string;
    credential: ExocortexCredential | undefined;
    correlationId: string;
  }): Promise<JoinWorkspaceResponse> {
    this.refuseToken(input.credential);
    const open = await this.openFor(input.userId);
    const { workspaceId, invitationId } = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateManyAndReturn({
        where: { ...open, tokenHash: hashInvitationToken(input.token) },
        data: { acceptedAt: new Date(), acceptedById: input.userId },
        select: { id: true, workspaceId: true, workspaceRole: true },
      });
      const row = claimed[0];
      if (row === undefined || row.workspaceId === null) throw AppError.notFound('Invitation');
      // Any other open one into this workspace ends with it, so nobody returns
      // with a left-over after being removed.
      await tx.invitation.updateMany({
        where: { email: open.email, workspaceId: row.workspaceId, ...STILL_OPEN },
        data: { revokedAt: new Date() },
      });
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
      return { workspaceId: row.workspaceId, invitationId: row.id };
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
      invitationId,
      userId: input.userId,
      workspaceId,
    });
    return { workspaceId };
  }

  /** Says no. The inviter sees it on the invitation; nothing else changes. */
  async decline(input: {
    token: string;
    userId: string;
    credential: ExocortexCredential | undefined;
  }): Promise<void> {
    this.refuseToken(input.credential);
    const declined = await this.prisma.invitation.updateMany({
      where: {
        ...(await this.openFor(input.userId)),
        tokenHash: hashInvitationToken(input.token),
      },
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
      ...STILL_OPEN,
      expiresAt: { gt: new Date() },
    };
  }
}
