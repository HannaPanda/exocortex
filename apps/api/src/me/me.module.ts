import { Module } from '@nestjs/common';

import { checkProviderKey, createGuardedFetch } from '@exocortex/ai';

import { RealtimeModule } from '../realtime/realtime.module';

import { AccountExportController } from './account-export.controller';
import { AccountExportService } from './account-export.service';
import { AiConnectionsController } from './ai-connections.controller';
import { AI_PROVIDER_KEY_CHECK, AiConnectionsService } from './ai-connections.service';
import { AiPrivacyController } from './ai-privacy.controller';
import { AiPrivacyService } from './ai-privacy.service';
import { ApiTokensController } from './api-tokens.controller';
import { ApiTokensService } from './api-tokens.service';
import { CalendarAccountsController } from './calendar-accounts.controller';
import { CALENDAR_DAV_FETCH, CalendarAccountsService } from './calendar-accounts.service';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { FavoritesController } from './favorites.controller';
import { FavoritesService } from './favorites.service';
import { ForeignContentController } from './foreign-content.controller';
import { ForeignContentService } from './foreign-content.service';
import { MemberMessagesController } from './member-messages.controller';
import { MemberMessagesService } from './member-messages.service';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';
import { PreferencesController } from './preferences.controller';
import { PreferencesService } from './preferences.service';
import { PushController } from './push.controller';
import { PushService } from './push.service';
import { SelfNoticeController } from './self-notice.controller';
import { SelfNoticeService } from './self-notice.service';

@Module({
  // `RealtimeModule` so revoking a token ends the streams opened with it (issue #435).
  imports: [RealtimeModule],
  controllers: [
    AccountExportController,
    AiConnectionsController,
    AiPrivacyController,
    ApiTokensController,
    CalendarAccountsController,
    ConnectionsController,
    FavoritesController,
    ForeignContentController,
    MemberMessagesController,
    NotificationPreferencesController,
    PreferencesController,
    PushController,
    SelfNoticeController,
  ],
  providers: [
    AccountExportService,
    AiConnectionsService,
    // A key only ever goes to the fixed address of the provider that issued it.
    { provide: AI_PROVIDER_KEY_CHECK, useValue: checkProviderKey },
    AiPrivacyService,
    ApiTokensService,
    CalendarAccountsService,
    {
      // The address is the person's to choose (issue #379): public addresses
      // only, judged at the socket, nothing followed (ADR-033, ADR-086).
      provide: CALENDAR_DAV_FETCH,
      useFactory: () => createGuardedFetch({ maxResponseBytes: 2 * 1024 * 1024 }),
    },
    ConnectionsService,
    FavoritesService,
    ForeignContentService,
    MemberMessagesService,
    NotificationPreferencesService,
    PreferencesService,
    PushService,
    SelfNoticeService,
  ],
})
export class MeModule {}
