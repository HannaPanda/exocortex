import { Inject, Injectable } from '@nestjs/common';

import { type ApiEnv } from '@exocortex/config';
import {
  deriveSelfNoticeState,
  type PushNotificationKind,
  QUEUE_NAMES,
  SELF_NOTICE_LIMITS,
  type SelfNoticeDeliveryState,
  selfNoticeErrorCode,
  type SelfNoticeRequest,
  type SelfNoticeResponse,
  type SelfNoticeStatusResponse,
  type SelfNoticeTarget,
} from '@exocortex/contracts';
import { type PrismaClient, telegramNoticeRecipients } from '@exocortex/database';
import { type QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { API_ENV } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform-tokens';

import { notificationTarget } from './notification-target';

const HOUR_MS = 60 * 60 * 1000;
/** Receipts older than this are never counted again and are deleted on the next send. */
const RECEIPT_KEEP_MS = 24 * HOUR_MS;
/** What a push carries at most; a lock screen shows two lines of it anyway. */
const PUSH_BODY_MAX = 500;

/** Which limit a send would cross, or null when it may go. */
export function selfNoticeLimitExceeded(counts: {
  credential: number;
  person: number;
}): keyof typeof SELF_NOTICE_LIMITS | null {
  if (counts.credential >= SELF_NOTICE_LIMITS.perCredentialPerHour) return 'perCredentialPerHour';
  if (counts.person >= SELF_NOTICE_LIMITS.perPersonPerHour) return 'perPersonPerHour';
  return null;
}

/**
 * The start of a long text, marked as cut. Measured in UTF-16 units, as the
 * push job's schema measures, and cut between graphemes, so an emoji or an
 * umlaut written as two code points is never split.
 */
export function cutForPush(text: string, max: number = PUSH_BODY_MAX): string {
  if (text.length <= max) return text;
  let kept = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
    text,
  )) {
    if (kept.length + segment.length > max - 1) break;
    kept += segment;
  }
  return `${kept.trimEnd()}…`;
}

/**
 * The words a Telegram delivery of kind `notice_self` carries until it is sent
 * (`channel_delivery.text`). Raw, never markup: the worker escapes them when
 * it builds the message, so nothing a script writes is read as formatting.
 */
export interface SelfNoticeWords {
  title: string;
  body: string;
  url: string | null;
}

/**
 * A message to oneself on one's own channels (issue #211, ADR-135 addendum).
 *
 * The recipient is the account behind the credential and nobody else: no
 * parameter names a person, a device or a chat, so the worst a leaked token
 * can do is make its own owner's phone buzz, within the limits below. Which
 * channels carry it is the person's own answer for the occasion `AGENT`
 * (ADR-052): every device listing it, and the linked chat while its
 * `TELEGRAM` pair is on. The answer counts what was set off per channel, so a
 * script that hears zero knows nobody listens and can fall back.
 *
 * Nothing here sends. Push is the worker's (it holds the signing key,
 * ADR-048), Telegram too (it holds the bot token, ADR-134); the API writes a
 * receipt, a push job and a `channel_delivery` whose chat is read when it is
 * sent.
 */
@Injectable()
export class SelfNoticeService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {}

  async send(
    userId: string,
    credential: string,
    request: SelfNoticeRequest,
  ): Promise<SelfNoticeResponse> {
    // Refused before anything is counted: a link elsewhere is the caller's
    // mistake, not a message.
    const url = notificationTarget(this.env.APP_URL, request.url);
    const { id, remainingThisHour } = await this.recordWithinLimits(userId, credential);
    const correlationId = crypto.randomUUID();

    const subscriptions = await this.prisma.pushSubscription.findMany({
      where: { userId, kinds: { has: 'AGENT' satisfies PushNotificationKind } },
      select: { id: true },
    });
    const devices = subscriptions.length;
    if (devices > 0) {
      // Pending until the worker answers for each device; a device that
      // stops listening before then is answered `dropped` by the worker.
      await this.prisma.selfNoticeTarget.createMany({
        data: subscriptions.map((subscription) => ({
          selfNoticeId: id,
          channel: 'PUSH' as const,
          deviceId: subscription.id,
        })),
      });
      await this.queues.enqueue(QUEUE_NAMES.push, {
        correlationId,
        userId,
        kind: 'AGENT',
        selfNoticeId: id,
        notification: {
          title: request.title,
          body: cutForPush(request.body),
          url,
          tag: request.tag ?? null,
        },
      });
    }

    const telegram = await this.queueTelegram(userId, id, correlationId, {
      title: request.title,
      body: request.body,
      url,
    });

    return {
      id,
      channels: { PUSH: devices, TELEGRAM: telegram },
      total: devices + telegram,
      remainingThisHour,
    };
  }

  /**
   * One delivery to the linked chat, when there is one and `AGENT`/`TELEGRAM`
   * is on. Without a bot on this deployment nothing could send it, so it is
   * not counted as set off.
   */
  private async queueTelegram(
    userId: string,
    selfNoticeId: string,
    correlationId: string,
    words: SelfNoticeWords,
  ): Promise<number> {
    if (this.env.TELEGRAM_WEBHOOK_SECRET === undefined) return 0;
    const recipients = await telegramNoticeRecipients(this.prisma, [userId], 'AGENT');
    if (!recipients.includes(userId)) return 0;
    const delivery = await this.prisma.channelDelivery.create({
      data: {
        channel: 'TELEGRAM',
        // Every message is its own: two identical lines from a script are two
        // events, and the receipt above already decided they may both go.
        idempotencyKey: `notice-self-${correlationId}`,
        userId,
        kind: 'notice_self',
        text: JSON.stringify(words),
        // The delivery's own status is the target's answer.
        selfNoticeTarget: { create: { selfNoticeId, channel: 'TELEGRAM' } },
      },
      select: { id: true },
    });
    await this.queues.enqueue(QUEUE_NAMES.channelDelivery, {
      correlationId,
      deliveryId: delivery.id,
    });
    return 1;
  }

  /**
   * Counts and records one send, or refuses it with `rate_limited`. Under an
   * advisory lock on the person, so two parallel sends cannot both take the
   * last slot. The receipt is written even when nobody listens: the limits
   * are about how often something writes, not about whether it arrives.
   */
  private async recordWithinLimits(
    userId: string,
    credential: string,
  ): Promise<{ id: string; remainingThisHour: number }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`self-notice:${userId}`}))`;
      const now = Date.now();
      const since = new Date(now - HOUR_MS);
      await tx.selfNotice.deleteMany({
        where: { userId, sentAt: { lt: new Date(now - RECEIPT_KEEP_MS) } },
      });
      const [fromCredential, forPerson] = await Promise.all([
        tx.selfNotice.count({ where: { userId, credential, sentAt: { gte: since } } }),
        tx.selfNotice.count({ where: { userId, sentAt: { gte: since } } }),
      ]);
      const exceeded = selfNoticeLimitExceeded({ credential: fromCredential, person: forPerson });
      if (exceeded !== null) {
        throw new AppError('rate_limited', `Too many messages (${exceeded} within an hour)`, {
          limit: exceeded,
          max: SELF_NOTICE_LIMITS[exceeded],
        });
      }
      const receipt = await tx.selfNotice.create({
        data: { userId, credential },
        select: { id: true },
      });
      return {
        id: receipt.id,
        remainingThisHour: Math.min(
          SELF_NOTICE_LIMITS.perCredentialPerHour - fromCredential - 1,
          SELF_NOTICE_LIMITS.perPersonPerHour - forPerson - 1,
        ),
      };
    });
  }

  /**
   * How far one's own message got (`GET /api/me/notify/:id`). Asked by
   * account, never by credential: any credential of the sender may read it,
   * and for anybody else a message that exists reads exactly like one that
   * does not (`not_found`), so an id says nothing about whose it is.
   */
  async status(userId: string, id: string): Promise<SelfNoticeStatusResponse> {
    const notice = await this.prisma.selfNotice.findFirst({
      where: { id, userId },
      select: {
        id: true,
        sentAt: true,
        targets: {
          orderBy: [{ channel: 'asc' }, { deviceId: 'asc' }],
          select: {
            channel: true,
            deviceId: true,
            status: true,
            reason: true,
            updatedAt: true,
            channelDelivery: { select: { status: true, lastError: true, sentAt: true } },
          },
        },
      },
    });
    if (notice === null) throw AppError.notFound('Message');
    const targets = notice.targets.map(selfNoticeTargetOf);
    return {
      id: notice.id,
      sentAt: notice.sentAt.toISOString(),
      ...deriveSelfNoticeState(targets),
      targets,
    };
  }
}

type StoredTarget = {
  channel: 'PUSH' | 'TELEGRAM';
  deviceId: string | null;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'DROPPED';
  reason: string | null;
  updatedAt: Date;
  channelDelivery: {
    status: 'PENDING' | 'SENT' | 'FAILED' | 'DROPPED';
    lastError: string | null;
    sentAt: Date | null;
  } | null;
};

/**
 * One target as its sender reads it. A Telegram target answers with its
 * delivery's status; one whose delivery is gone (pruned, never by itself
 * within the day a message is kept) has nothing left to say and is dropped.
 * A reason is passed on only as a code.
 */
export function selfNoticeTargetOf(target: StoredTarget): SelfNoticeTarget {
  if (target.channel === 'TELEGRAM') {
    const delivery = target.channelDelivery;
    if (delivery === null) {
      return {
        channel: 'TELEGRAM',
        deviceId: null,
        status: 'dropped',
        error: 'delivery_gone',
        updatedAt: target.updatedAt.toISOString(),
      };
    }
    const status = delivery.status.toLowerCase() as SelfNoticeDeliveryState;
    return {
      channel: 'TELEGRAM',
      deviceId: null,
      status,
      error: status === 'sent' ? null : selfNoticeErrorCode(delivery.lastError),
      updatedAt: (delivery.sentAt ?? target.updatedAt).toISOString(),
    };
  }
  const status = target.status.toLowerCase() as SelfNoticeDeliveryState;
  return {
    channel: 'PUSH',
    deviceId: target.deviceId,
    status,
    error: status === 'sent' ? null : selfNoticeErrorCode(target.reason),
    updatedAt: target.updatedAt.toISOString(),
  };
}
