import { Module } from '@nestjs/common';

import { AttentionModule } from '../attention/attention.module';

import { ChannelApprovalsController } from './channel-approvals.controller';
import { ChannelApprovalsService } from './channel-approvals.service';
import { ChannelLinksController } from './channel-links.controller';
import { ChannelLinksService } from './channel-links.service';
import { TelegramWebhookController } from './telegram-webhook.controller';
import { TelegramWebhookService } from './telegram-webhook.service';

/**
 * Messaging channels (issue #211, ADR-134): the Telegram webhook and a
 * person's own link. What a message does once it is received is the
 * worker's (`apps/worker/src/channels`), behind the `channel-inbound` queue.
 * `AttentionModule`, because a button pressed under a notice answers an
 * approval through the same service as a click in the browser (ADR-137).
 */
@Module({
  imports: [AttentionModule],
  controllers: [TelegramWebhookController, ChannelApprovalsController, ChannelLinksController],
  providers: [TelegramWebhookService, ChannelApprovalsService, ChannelLinksService],
})
export class ChannelsModule {}
