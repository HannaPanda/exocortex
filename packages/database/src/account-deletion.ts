import { createHash } from 'node:crypto';

import { revokeAppDevices } from './app-devices';
import { recordChannelEvent } from './channels';
import { type PrismaClient, type PrismaTransactionClient } from './client';

/**
 * What the API's request and the worker's job both have to agree on when an
 * account is deleted (issue #150 stage 2, ADR-131): which credentials go the
 * moment it is locked, and which workspaces go with it, stay, or block it.
 */

/**
 * Takes every credential away from an account and switches it off.
 *
 * The same four things disabling does (`AdminService.setUserDisabled`): the
 * account is marked disabled, which `packages/auth`'s session hook refuses a
 * new sign-in for; every session row goes, every API token is revoked, and
 * the OAuth token rows go, so a connector cannot renew itself. Run inside the
 * caller's transaction; publishing the realtime revocation is the caller's.
 * Answers the `disabledAt` the account had before, so a cancelled deletion
 * can put it back.
 */
export async function lockAccountCredentials(
  tx: PrismaTransactionClient,
  userId: string,
  now: Date,
): Promise<{ found: boolean; previousDisabledAt: Date | null }> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { disabledAt: true } });
  if (user === null) return { found: false, previousDisabledAt: null };
  if (user.disabledAt === null) {
    await tx.user.update({ where: { id: userId }, data: { disabledAt: now } });
  }
  await tx.session.deleteMany({ where: { userId } });
  await tx.apiToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
  await tx.oauthAccessToken.deleteMany({ where: { userId } });
  await tx.oauthRefreshToken.deleteMany({ where: { userId } });
  // A signed-in app (issue #434) renews itself like a connector does.
  await revokeAppDevices(tx, { userId, reason: 'account_locked', now });
  // A messenger link is a way in, like a token: a locked account takes no
  // more messages and is sent nothing (issue #211, ADR-134). Linking again
  // after a re-enable takes a new code.
  const links = await tx.channelBinding.findMany({
    where: { userId },
    select: { channel: true, externalUserId: true },
  });
  for (const link of links) {
    await recordChannelEvent(tx, {
      channel: link.channel,
      kind: 'unlinked',
      userId,
      externalUserId: link.externalUserId,
      detail: 'account_locked',
      now,
    });
  }
  await tx.channelBinding.deleteMany({ where: { userId } });
  return { found: true, previousDisabledAt: user.disabledAt };
}

export interface AccountWorkspace {
  id: string;
  name: string;
  isMemory: boolean;
  role: string;
  memberCount: number;
}

export interface AccountWorkspaces {
  /** The person is the only member: deleted with everything in it. */
  sole: AccountWorkspace[];
  /** Other people are members too: the person's content stays, pseudonymised. */
  shared: AccountWorkspace[];
  /** Shared, and the person is its only OWNER: the deletion waits for a transfer. */
  blocking: AccountWorkspace[];
}

/**
 * Sorts the person's memberships by what a deletion does to each workspace.
 *
 * Membership is the whole test, deliberately: an agent account that is a
 * member of a memory workspace counts as another member, because the system
 * cannot tell a person who never signs in from an agent, and keeping content
 * is the side to err on.
 */
export async function classifyAccountWorkspaces(
  prisma: PrismaClient | PrismaTransactionClient,
  userId: string,
): Promise<AccountWorkspaces> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    select: {
      role: true,
      workspace: {
        select: {
          id: true,
          name: true,
          isMemory: true,
          members: { select: { userId: true, role: true } },
        },
      },
    },
    orderBy: { workspace: { name: 'asc' } },
  });
  const result: AccountWorkspaces = { sole: [], shared: [], blocking: [] };
  for (const membership of memberships) {
    const { workspace } = membership;
    const others = workspace.members.filter((member) => member.userId !== userId);
    const entry: AccountWorkspace = {
      id: workspace.id,
      name: workspace.name,
      isMemory: workspace.isMemory,
      role: membership.role,
      memberCount: workspace.members.length,
    };
    if (others.length === 0) {
      result.sole.push(entry);
      continue;
    }
    result.shared.push(entry);
    if (membership.role === 'OWNER' && !others.some((member) => member.role === 'OWNER')) {
      result.blocking.push(entry);
    }
  }
  return result;
}

/**
 * What a file deleted for good keeps of its text: nothing (issue #150, found
 * in stage 1). Its objects are deleted with it, so the extracted, corrected and
 * described text would otherwise be the last copy of its content. Spread into
 * every update that deletes an attachment's objects; one that only goes into
 * the trash (`restorable`, issue #413) keeps text and objects alike.
 */
export const DELETED_ATTACHMENT_TEXT: {
  extractedText: null;
  correctedText: null;
  imageDescription: null;
  textPageStarts: number[];
} = {
  extractedText: null,
  correctedText: null,
  imageDescription: null,
  textPageStarts: [],
};

/**
 * What the register of deleted accounts stores instead of an account's id
 * (issue #150 stage 3, ADR-132): the hex SHA-256 of a fixed prefix and the
 * id. The register outlives the account and travels with every backup, so it
 * names nobody by itself; matching it against the ids of a restored database
 * is all it is for. The migration that filled the register computes the same
 * value in SQL (`20270101010000_account_deletion_register`).
 */
export function accountDeletionRegisterHash(userId: string): string {
  return createHash('sha256').update(`exocortex-account-deletion:${userId}`, 'utf8').digest('hex');
}
