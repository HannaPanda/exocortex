import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { OutboxService } from '../common/outbox.service';
import { RealtimeModule } from '../realtime/realtime.module';

import {
  AdminInvitationsController,
  PublicInvitationsController,
  ReceivedInvitationsController,
  WorkspaceInvitationsController,
} from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { ReceivedInvitationsService } from './received-invitations.service';

/**
 * Invitations (issue #3).
 *
 * Depends on `AuthModule` for the one thing it must not duplicate: Better
 * Auth's configured password hasher, so an invited account's credential is
 * byte-for-byte what a sign-up would have produced. The relay comes from
 * `PlatformModule`'s `MAILER`, which is global (issue #102).
 */
@Module({
  imports: [AuthModule, RealtimeModule],
  controllers: [
    AdminInvitationsController,
    WorkspaceInvitationsController,
    PublicInvitationsController,
    ReceivedInvitationsController,
  ],
  providers: [InvitationsService, ReceivedInvitationsService, OutboxService],
  exports: [InvitationsService],
})
export class InvitationsModule {}
