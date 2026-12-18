import { Module } from '@nestjs/common';

import { ChannelLinksController } from './channel-links.controller';
import { ChannelLinksService } from './channel-links.service';
import { TelegramWebhookController } from './telegram-webhook.controller';
import { TelegramWebhookService } from './telegram-webhook.service';

/**
 * Messaging channels (issue #211, ADR-134): the Telegram webhook and a
 * person's own link. What a message does once it is received is the
 * worker's (`apps/worker/src/channels`), behind the `channel-inbound` queue.
 */
@Module({
  controllers: [TelegramWebhookController, ChannelLinksController],
  providers: [TelegramWebhookService, ChannelLinksService],
})
export class ChannelsModule {}
