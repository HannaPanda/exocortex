import { Module } from '@nestjs/common';

import { ApiTokensController } from './api-tokens.controller';
import { ApiTokensService } from './api-tokens.service';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { FavoritesController } from './favorites.controller';
import { FavoritesService } from './favorites.service';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';
import { PreferencesController } from './preferences.controller';
import { PreferencesService } from './preferences.service';
import { PushController } from './push.controller';
import { PushService } from './push.service';

@Module({
  controllers: [
    ApiTokensController,
    ConnectionsController,
    FavoritesController,
    NotificationPreferencesController,
    PreferencesController,
    PushController,
  ],
  providers: [
    ApiTokensService,
    ConnectionsService,
    FavoritesService,
    NotificationPreferencesService,
    PreferencesService,
    PushService,
  ],
})
export class MeModule {}
