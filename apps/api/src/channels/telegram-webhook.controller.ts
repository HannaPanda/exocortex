import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { Public } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';

import { TelegramWebhookService } from './telegram-webhook.service';

/** The header Telegram sends the secret in (Bot API `setWebhook`, `secret_token`). */
export const TELEGRAM_SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/** The path Telegram is told to call. Also read by the body-size hook in `http-app.ts`. */
export const TELEGRAM_WEBHOOK_PATH = '/api/channels/telegram/webhook';

/**
 * Telegram's webhook (issue #211, ADR-134). Public, because Telegram holds no
 * session: the secret it sends back is the whole of its authority, compared
 * in constant time. Kept out of the OpenAPI document, since no client of this
 * API ever calls it.
 *
 * Throttled per address well above what one bot's traffic needs. The body is
 * capped before it is parsed (`http-app.ts`), and every known message is
 * acknowledged with 200 at once, because anything else makes Telegram
 * deliver it again.
 */
@ApiExcludeController()
@Controller('api/channels/telegram')
export class TelegramWebhookController {
  constructor(private readonly webhook: TelegramWebhookService) {}

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Headers(TELEGRAM_SECRET_HEADER) secret: unknown,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    await this.webhook.receive({
      secretHeader: secret,
      body,
      correlationId: currentCorrelationId(),
    });
    return { ok: true };
  }
}
