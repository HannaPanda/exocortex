import { Module } from '@nestjs/common';

import { RealtimeModule } from '../realtime/realtime.module';

import { AppAuthController } from './app-auth.controller';
import { AppAuthService } from './app-auth.service';
import { AppDevicesController } from './app-devices.controller';

/** Sign-in for the native apps and the person's list of them (issue #434, ADR-138). */
@Module({
  imports: [RealtimeModule],
  controllers: [AppAuthController, AppDevicesController],
  providers: [AppAuthService],
})
export class AppAuthModule {}
