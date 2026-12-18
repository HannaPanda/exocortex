import { Inject, Injectable } from '@nestjs/common';

import {
  type NotificationPreferencesResponse,
  type UpdateNotificationPreferenceRequest,
} from '@exocortex/contracts';
import {
  listNotificationPreferences,
  notificationPreferenceRefusal,
  type PrismaClient,
  setNotificationPreference,
} from '@exocortex/database';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { AppError } from '../common/app-error';
import { readerLocale, type ReaderLocaleHeaders } from '../common/reader-locale';
import { PRISMA } from '../platform/platform-tokens';

/** How a session minted by the worker for a run is named (`SessionGuard`). */
const SERVICE_SESSION_PREFIX = 'service:';

/**
 * The account-wide half of "tell me about this" (issue #105, ADR-052).
 *
 * Thin on purpose. What a pair means, which modes it allows and what holds
 * while nobody has decided are all in `NOTIFICATION_CATALOG` and the resolver
 * beside it in `@exocortex/database`, because the worker has to reach the same
 * answers while dispatching the outbox and a second copy here would be a
 * second policy.
 */
@Injectable()
export class NotificationPreferencesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  /**
   * Every account-wide pair, named in the requester's language. The words come
   * from `account.notifications.kinds`, the same entries the settings page
   * reads, so an agent and the browser call an occasion the same thing.
   */
  async list(
    userId: string,
    headers: ReaderLocaleHeaders,
  ): Promise<NotificationPreferencesResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const [locale, stored] = await Promise.all([
      readerLocale(this.prisma, userId, headers),
      // The admins' occasions only for an admin (issue #211): a switch for
      // something that never arrives is a promise nothing keeps.
      listNotificationPreferences(this.prisma, userId, { isAdmin: user?.role === 'ADMIN' }),
    ]);
    const t = serverTranslator(locale, 'account');
    return {
      preferences: stored.map((preference) => ({
        ...preference,
        label: t(`notifications.kinds.${preference.kind}.label`),
        description: t(`notifications.kinds.${preference.kind}.description`),
      })),
    };
  }

  async update(
    actor: { userId: string; sessionId: string },
    body: UpdateNotificationPreferenceRequest,
    headers: ReaderLocaleHeaders,
  ): Promise<NotificationPreferencesResponse> {
    const { userId } = actor;
    // What reaches a person's messenger is theirs to decide, not a run's
    // (issue #211, ADR-135): a sentence on a page somebody else wrote must
    // not be able to switch a Telegram notice on or off. The same refusal as
    // for the link itself (ADR-134).
    if (body.channel === 'TELEGRAM' && actor.sessionId.startsWith(SERVICE_SESSION_PREFIX)) {
      throw new AppError(
        'channel_from_run',
        "A run of the built-in AI cannot change what reaches a person's messenger",
      );
    }
    const refusal = notificationPreferenceRefusal(body.kind, body.channel, body.mode);
    if (refusal === 'unsupported_pair') {
      throw AppError.validation(
        `${body.kind} is not delivered over ${body.channel} in this deployment`,
      );
    }
    if (refusal === 'device_scoped') {
      // Not an oversight and not a missing feature: push preferences are a
      // column on the device (ADR-048). Saying so is more useful than a
      // generic refusal, because the caller has somewhere else to go.
      throw AppError.validation(
        `${body.channel} preferences are stored per device; use /api/me/push/devices`,
      );
    }
    if (refusal === 'unsupported_mode') {
      throw AppError.validation(
        `${body.mode} is not one of the delivery modes for ${body.kind} over ${body.channel}`,
      );
    }

    await setNotificationPreference(this.prisma, userId, body.kind, body.channel, body.mode);
    return this.list(userId, headers);
  }
}
