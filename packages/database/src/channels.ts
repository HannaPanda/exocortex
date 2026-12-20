import { createHash } from 'node:crypto';

import { type NotificationKind, notificationSupport } from '@exocortex/contracts';

import { type ChannelKind, type PrismaClient } from './client';

/**
 * What the API and the worker share about messaging channels (issue #211,
 * ADR-134): how a pairing code is stored, which workspace a channel's
 * conversations go to, and the audit trail. Both sides write it, so it lives
 * where both can reach it.
 */

/** The stored form of a pairing code: a SHA-256, never the code itself. */
export function hashChannelPairingCode(normalizedCode: string): string {
  return createHash('sha256').update(`exocortex-channel-pairing:${normalizedCode}`).digest('hex');
}

/**
 * The stored form of an approval button's value (ADR-137): a SHA-256 under a
 * prefix of its own, so it can never be mistaken for a pairing code's.
 */
export function hashChannelApprovalToken(value: string): string {
  return createHash('sha256').update(`exocortex-channel-approval:${value}`).digest('hex');
}

type ChannelClient = Pick<PrismaClient, 'workspaceMember' | 'channelEvent'>;

/**
 * The workspace a channel's new conversation goes to: the one the person
 * chose while they are still a member of it, otherwise the first of their own
 * list (the order the workspace switcher shows), never a memory workspace.
 * The person's membership is the whole test; nothing a message says names a
 * workspace (ADR-134).
 */
export async function resolveChannelWorkspace(
  prisma: Pick<PrismaClient, 'workspaceMember'>,
  input: { userId: string; preferredWorkspaceId: string | null },
): Promise<{ id: string; name: string } | null> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId: input.userId, workspace: { isMemory: false } },
    select: { position: true, createdAt: true, workspace: { select: { id: true, name: true } } },
  });
  if (memberships.length === 0) return null;
  const preferred = memberships.find(
    (membership) => membership.workspace.id === input.preferredWorkspaceId,
  );
  if (preferred !== undefined) return preferred.workspace;
  const ordered = [...memberships].sort((left, right) => {
    if (left.position !== null && right.position !== null) return left.position - right.position;
    if (left.position !== null) return -1;
    if (right.position !== null) return 1;
    return left.createdAt.getTime() - right.createdAt.getTime();
  });
  return ordered[0]?.workspace ?? null;
}

/** How long refusals of one sender are counted on one row. */
const REFUSAL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Writes one entry of the channel's audit trail (ADR-134). Ids and codes
 * only. A refusal of the same sender within the hour adds to the row it
 * already has, so a stranger writing a thousand messages writes one row.
 */
export async function recordChannelEvent(
  prisma: ChannelClient,
  input: {
    channel: ChannelKind;
    kind:
      | 'code_issued'
      | 'linked'
      | 'unlinked'
      | 'sender_refused'
      | 'code_refused'
      /** A button press that answered an approval (ADR-137); `detail` is the outcome. */
      | 'approval_answered'
      /** A button press that answered nothing; `detail` is why, never shown to the sender. */
      | 'approval_refused'
      /** The person switched the approval buttons `on` or `off` (`detail`). */
      | 'approval_buttons'
      /** The person chose a new pause before a new conversation, in minutes (`detail`, issue #426). */
      | 'new_conversation_after';
    userId?: string | null;
    externalUserId?: string | null;
    detail?: string | null;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  if (
    (input.kind === 'sender_refused' ||
      input.kind === 'code_refused' ||
      input.kind === 'approval_refused') &&
    input.externalUserId != null
  ) {
    const recent = await prisma.channelEvent.findFirst({
      where: {
        channel: input.channel,
        kind: input.kind,
        externalUserId: input.externalUserId,
        detail: input.detail ?? null,
        createdAt: { gte: new Date(now.getTime() - REFUSAL_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (recent !== null) {
      await prisma.channelEvent.update({
        where: { id: recent.id },
        data: { count: { increment: 1 } },
      });
      return;
    }
  }
  await prisma.channelEvent.create({
    data: {
      channel: input.channel,
      kind: input.kind,
      userId: input.userId ?? null,
      externalUserId: input.externalUserId ?? null,
      detail: input.detail ?? null,
      createdAt: now,
    },
  });
}

/** How many codes one sender got wrong in the last hour; the pairing stops answering at five. */
export async function recentRefusedCodes(
  prisma: Pick<PrismaClient, 'channelEvent'>,
  input: { channel: ChannelKind; externalUserId: string; now?: Date },
): Promise<number> {
  const now = input.now ?? new Date();
  const rows = await prisma.channelEvent.findMany({
    where: {
      channel: input.channel,
      kind: 'code_refused',
      externalUserId: input.externalUserId,
      createdAt: { gte: new Date(now.getTime() - REFUSAL_WINDOW_MS) },
    },
    select: { count: true },
  });
  return rows.reduce((sum, row) => sum + row.count, 0);
}

/**
 * Of `userIds`, those a Telegram notification of `kind` would reach now
 * (issue #211, ADR-135): a live link, an account that is not locked, and the
 * `TELEGRAM` pair of this occasion switched on (ADR-052). Asked before a
 * delivery row is written, so an unwanted notice costs no row and no job; the
 * delivery asks about the link and the account again when it sends.
 */
export async function telegramNoticeRecipients(
  prisma: Pick<PrismaClient, 'channelBinding' | 'notificationPreference'>,
  userIds: readonly string[],
  kind: NotificationKind,
): Promise<string[]> {
  const support = notificationSupport(kind, 'TELEGRAM');
  if (support === undefined || userIds.length === 0) return [];
  const linked = await prisma.channelBinding.findMany({
    where: {
      channel: 'TELEGRAM',
      userId: { in: [...new Set(userIds)] },
      user: { disabledAt: null },
    },
    select: { userId: true },
  });
  if (linked.length === 0) return [];
  const linkedIds = new Set(linked.map((row) => row.userId));
  const stored = await prisma.notificationPreference.findMany({
    where: { userId: { in: [...linkedIds] }, kind, channel: 'TELEGRAM' },
    select: { userId: true, mode: true },
  });
  const modes = new Map(stored.map((row) => [row.userId, row.mode]));
  return userIds.filter(
    (userId, index) =>
      userIds.indexOf(userId) === index &&
      linkedIds.has(userId) &&
      (modes.get(userId) ?? support.defaultMode) === 'IMMEDIATE',
  );
}
