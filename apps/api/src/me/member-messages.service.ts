import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  MEMBER_MESSAGE_LIMITS,
  type MemberMessageConnection,
  type MemberMessageRecipient,
  type MemberMessageRecipientsResponse,
  type PushNotificationKind,
  QUEUE_NAMES,
  type SendMemberMessageRequest,
  type SendMemberMessageResponse,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { API_ENV } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform-tokens';

const HOUR_MS = 60 * 60 * 1000;
/** Receipts older than this are never counted again and are deleted on the next send. */
const RECEIPT_KEEP_MS = 24 * HOUR_MS;

/**
 * Short messages from one person to another, delivered as push
 * (issue #394, ADR-117).
 *
 * `PushService.send` reaches only one's own devices, on purpose; this is the
 * one way to make somebody else's phone buzz, so it asks three things the
 * self-addressed route never has to:
 *
 * - **Is the recipient somebody the sender works with?** A shared workspace
 *   (not an agent memory area) or a live page share between the two, in
 *   either direction. Anybody else gets the same `not_found` as an id that
 *   does not exist, so the route cannot be used to find out who has an
 *   account here.
 * - **How often?** Receipts in `member_message` are counted over a rolling
 *   hour per pair, per sender and per recipient (`MEMBER_MESSAGE_LIMITS`),
 *   under an advisory lock on the sender so two parallel sends cannot both
 *   take the last slot.
 * - **May the link go along?** Only when the sender reaches the page and the
 *   recipient may see it themselves; otherwise the link is dropped and the
 *   answer says so. The message still goes.
 *
 * The sender's name is always the notification's title, in the recipient's
 * language (ADR-062), so a message can never pass for a system notice.
 */
@Injectable()
export class MemberMessagesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(API_ENV) private readonly env: ApiEnv,
    private readonly access: WorkspaceAccessService,
  ) {}

  /** Everybody this person may write to, by name. */
  async recipients(senderId: string): Promise<MemberMessageRecipientsResponse> {
    const connections = await this.connections(senderId);
    if (connections.size === 0) return { recipients: [] };
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...connections.keys()] }, disabledAt: null },
      select: { id: true, name: true },
    });
    const recipients: MemberMessageRecipient[] = users
      .map((user) => ({
        userId: user.id,
        name: user.name,
        connection: connections.get(user.id) ?? 'share',
      }))
      .sort((left, right) => left.name.localeCompare(right.name, 'de'));
    return { recipients };
  }

  async send(
    senderId: string,
    request: SendMemberMessageRequest,
  ): Promise<SendMemberMessageResponse> {
    const recipientId = request.recipientId;
    // Oneself is not somebody one works with; `exo_push_send` is that route.
    if (recipientId === senderId || !(await this.isConnected(senderId, recipientId))) {
      throw AppError.notFound('The recipient');
    }
    const recipient = await this.prisma.user.findUnique({
      where: { id: recipientId },
      select: { locale: true, disabledAt: true },
    });
    if (recipient === null || recipient.disabledAt !== null) {
      throw AppError.notFound('The recipient');
    }
    const sender = await this.prisma.user.findUnique({
      where: { id: senderId },
      select: { name: true },
    });
    if (sender === null) throw AppError.unauthenticated();

    const url =
      request.documentId === undefined
        ? null
        : await this.linkFor(senderId, recipientId, request.documentId);

    const remainingForRecipient = await this.recordWithinLimits(senderId, recipientId);

    const devices = await this.prisma.pushSubscription.count({
      where: {
        userId: recipientId,
        kinds: { has: 'MEMBER_MESSAGE' satisfies PushNotificationKind },
      },
    });
    if (devices > 0) {
      // In the recipient's language, not the sender's (ADR-062).
      const t = serverTranslator(resolveLocale({ preference: recipient.locale }), 'push');
      await this.queues.enqueue(QUEUE_NAMES.push, {
        correlationId: crypto.randomUUID(),
        userId: recipientId,
        kind: 'MEMBER_MESSAGE',
        notification: {
          title: t('memberMessage.title', { name: sender.name, title: request.title }),
          body: request.body,
          url,
          // Messages from one person stack on one line: the newest is the one
          // worth reading, and ten would otherwise fill a lock screen.
          tag: `member-message:${senderId}`,
        },
      });
    }

    return {
      queued: devices > 0,
      linkIncluded: url !== null,
      remainingForRecipient,
    };
  }

  /**
   * Counts and records one send, or refuses it with `rate_limited`.
   *
   * The receipt is written even when no device listens: the limits are about
   * how often somebody writes, not about how often it happens to arrive.
   */
  private async recordWithinLimits(senderId: string, recipientId: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`member-message:${senderId}`}))`;
      const now = Date.now();
      const since = new Date(now - HOUR_MS);
      await tx.memberMessage.deleteMany({
        where: { senderId, sentAt: { lt: new Date(now - RECEIPT_KEEP_MS) } },
      });
      const [pair, fromSender, toRecipient] = await Promise.all([
        tx.memberMessage.count({ where: { senderId, recipientId, sentAt: { gte: since } } }),
        tx.memberMessage.count({ where: { senderId, sentAt: { gte: since } } }),
        tx.memberMessage.count({ where: { recipientId, sentAt: { gte: since } } }),
      ]);
      const exceeded = memberMessageLimitExceeded({ pair, fromSender, toRecipient });
      if (exceeded !== null) {
        throw new AppError('rate_limited', `Too many messages (${exceeded} within an hour)`, {
          limit: exceeded,
          max: MEMBER_MESSAGE_LIMITS[exceeded],
        });
      }
      await tx.memberMessage.create({ data: { senderId, recipientId } });
      return MEMBER_MESSAGE_LIMITS.perPairPerHour - pair - 1;
    });
  }

  /**
   * The address a tap opens, or null when the recipient may not see the page.
   *
   * The sender has to reach the page first: a page they cannot see is the
   * same `not_found` it is everywhere else, so the route cannot be used to
   * probe page ids. Asked within the sender's request, so a page-confined
   * credential (ADR-044) cannot link outside its confinement either.
   */
  private async linkFor(
    senderId: string,
    recipientId: string,
    documentId: string,
  ): Promise<string | null> {
    const own = await this.access.findDocumentContext(documentId, senderId);
    if (own === null) throw AppError.notFound('The page');
    const theirs = await this.access.findDocumentContext(documentId, recipientId);
    if (theirs === null || theirs.document.archivedAt !== null) return null;
    const base = this.env.APP_URL.replace(/\/$/, '');
    // A person who reaches the page only through a share opens it in the
    // shared view; the workspace address would answer them with nothing.
    return theirs.grant.source === 'share'
      ? `${base}/geteilt/${documentId}`
      : `${base}/arbeitsbereich/${theirs.workspaceId}/seite/${documentId}`;
  }

  private async isConnected(senderId: string, recipientId: string): Promise<boolean> {
    return (await this.connections(senderId, recipientId)).has(recipientId);
  }

  /**
   * Who is connected to `senderId`, and how. A workspace connection wins over
   * a share. Agent memory areas do not count: their other members are agent
   * accounts, which have no phone to reach.
   */
  private async connections(
    senderId: string,
    only?: string,
  ): Promise<Map<string, MemberMessageConnection>> {
    const result = new Map<string, MemberMessageConnection>();
    const now = new Date();
    const userFilter = only === undefined ? { not: senderId } : only;

    const shares = await this.prisma.documentShare.findMany({
      where: {
        kind: 'USER',
        revokedAt: null,
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          {
            OR: [
              { createdById: senderId, granteeId: userFilter },
              { granteeId: senderId, createdById: userFilter },
            ],
          },
        ],
      },
      select: { createdById: true, granteeId: true },
    });
    for (const share of shares) {
      const other = share.createdById === senderId ? share.granteeId : share.createdById;
      if (other !== null && other !== senderId) result.set(other, 'share');
    }

    const members = await this.prisma.workspaceMember.findMany({
      where: {
        userId: userFilter,
        workspace: {
          isMemory: false,
          members: { some: { userId: senderId } },
        },
      },
      select: { userId: true },
    });
    for (const member of members) result.set(member.userId, 'workspace');
    return result;
  }
}

/** Which limit a send would cross, or null. Pure, so the order is testable. */
export function memberMessageLimitExceeded(counts: {
  pair: number;
  fromSender: number;
  toRecipient: number;
}): keyof typeof MEMBER_MESSAGE_LIMITS | null {
  if (counts.pair >= MEMBER_MESSAGE_LIMITS.perPairPerHour) return 'perPairPerHour';
  if (counts.fromSender >= MEMBER_MESSAGE_LIMITS.perSenderPerHour) return 'perSenderPerHour';
  if (counts.toRecipient >= MEMBER_MESSAGE_LIMITS.perRecipientPerHour) {
    return 'perRecipientPerHour';
  }
  return null;
}
