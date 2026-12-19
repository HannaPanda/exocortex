import { Inject, Injectable } from '@nestjs/common';

import { type ApiEnv } from '@exocortex/config';
import { CHANNEL_INBOUND_PER_MINUTE, QUEUE_NAMES } from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';

import { readTelegramUpdate, webhookSecretMatches } from './telegram-update';

/** What the webhook did with a call, for the test and the log; Telegram only ever sees 200. */
export type WebhookOutcome = 'queued' | 'duplicate' | 'dropped' | 'rate_limited';

/**
 * The inbound half of the Telegram channel (issue #211, ADR-134).
 *
 * Recognises Telegram by the secret it sends, stores the update under its
 * unique id and queues it, then answers at once. Nothing here decides who the
 * sender is or what they asked: that is the worker's, behind the queue, so a
 * long run never holds a webhook call open and a restart never loses a
 * message that was acknowledged.
 */
@Injectable()
export class TelegramWebhookService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async receive(input: {
    secretHeader: unknown;
    body: unknown;
    correlationId: string;
  }): Promise<WebhookOutcome> {
    const expected = this.env.TELEGRAM_WEBHOOK_SECRET;
    // Off is indistinguishable from absent: a deployment without the channel
    // has no webhook to find.
    if (expected === undefined) throw AppError.notFound('Route');
    if (!webhookSecretMatches(expected, input.secretHeader)) {
      throw AppError.unauthenticated('The webhook secret does not match');
    }

    const message = readTelegramUpdate(input.body);
    if (message === null) return 'dropped';

    const now = new Date();
    const recent = await this.prisma.channelInboundUpdate.count({
      where: {
        channel: 'TELEGRAM',
        externalChatId: message.externalChatId,
        receivedAt: { gte: new Date(now.getTime() - 60_000) },
      },
    });
    const limited = recent >= CHANNEL_INBOUND_PER_MINUTE;

    let rowId: string;
    try {
      const row = await this.prisma.channelInboundUpdate.create({
        data: {
          channel: 'TELEGRAM',
          updateId: BigInt(message.updateId),
          externalChatId: message.externalChatId,
          externalUserId: message.externalUserId,
          externalMessageId: message.externalMessageId,
          chatType: message.chatType,
          kind: message.kind,
          // A message over the limit is kept as a record and never read.
          text: limited ? null : message.text,
          // A pressed button (ADR-137): the press's id and the hash of its
          // value, never the value. Over the limit it is not even looked at.
          callbackQueryId: limited ? null : message.callbackQueryId,
          callbackDataHash: limited ? null : message.callbackDataHash,
          ...(limited || message.file === null
            ? {}
            : {
                fileId: message.file.fileId,
                // A 4 GB file is larger than the column; past the 20 MB the
                // Bot API hands over, only "too large" matters.
                fileSize:
                  message.file.fileSize === null
                    ? null
                    : Math.min(message.file.fileSize, 2_147_483_647),
                fileName: message.file.fileName,
                mediaGroupId: message.mediaGroupId,
                // A voice message's declared length (ADR-136), bounded like the size.
                fileDuration:
                  message.file.durationSeconds === undefined ||
                  message.file.durationSeconds === null
                    ? null
                    : Math.min(message.file.durationSeconds, 2_147_483_647),
              }),
          receivedAt: now,
          ...(limited
            ? { status: 'IGNORED', outcome: 'rate_limited', processedAt: now }
            : { status: 'PENDING' }),
        },
        select: { id: true },
      });
      rowId = row.id;
    } catch (error) {
      // Telegram delivers an update again until it sees a 200; the unique
      // update id turns every repeat into nothing.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return 'duplicate';
      }
      throw error;
    }
    if (limited) {
      this.logger.warn('Telegram chat over its message limit', { rowId });
      return 'rate_limited';
    }

    try {
      await this.queues.enqueue(QUEUE_NAMES.channelInbound, {
        correlationId: input.correlationId,
        kind: 'update',
        updateRowId: rowId,
      });
    } catch (error) {
      // The row is stored and stays PENDING; `sweep-channels` queues it again
      // within minutes. Answering 200 is still right: the update is safe.
      this.logger.error('Could not queue a received Telegram message', error, { rowId });
    }
    return 'queued';
  }
}
