import { Module } from '@nestjs/common';

import { createGuardedFetch } from '@exocortex/ai';

import { AttentionModule } from '../attention/attention.module';
import { AuthModule } from '../auth/auth.module';
import { ChangesetsModule } from '../changesets/changesets.module';
import { API_ENV } from '../common/logger.provider';
import { RealtimeModule } from '../realtime/realtime.module';

import { AppApprovalsService } from './app-approvals.service';
import {
  AppAttestationRevocationsService,
  ATTESTATION_STATUS_FETCH,
  ATTESTATION_STATUS_MAX_BYTES,
} from './app-attestation-revocations.service';
import {
  APP_ATTESTATION_ROOTS,
  APP_RELEASE_SIGNING_DIGESTS,
  productionAttestationRoots,
  releaseSigningDigestsOf,
} from './app-attestation-tokens';
import { AppAuthController } from './app-auth.controller';
import { AppAuthService } from './app-auth.service';
import { AppDecisionsService } from './app-decisions.service';
import { AppDeviceController } from './app-device.controller';
import { AppDevicesController } from './app-devices.controller';

/**
 * Sign-in for the native apps and the person's list of them (issue #434,
 * ADR-138), and since issue #438 (ADR-140) deciding approvals, proposals and
 * questions in the app with a signature of its attested key. Attention and
 * changesets because a decision goes through their services as the browser's
 * click does; auth for the password that switches approvals on.
 */
@Module({
  imports: [RealtimeModule, AuthModule, AttentionModule, ChangesetsModule],
  controllers: [AppAuthController, AppDevicesController, AppDeviceController],
  providers: [
    AppAuthService,
    AppApprovalsService,
    AppDecisionsService,
    AppAttestationRevocationsService,
    // Google's roots, vendored; the tests' seam is this provider, nothing else.
    { provide: APP_ATTESTATION_ROOTS, useFactory: productionAttestationRoots },
    {
      provide: APP_RELEASE_SIGNING_DIGESTS,
      useFactory: releaseSigningDigestsOf,
      inject: [API_ENV],
    },
    {
      // The one network call of the attestation: Google's revocation list,
      // through the guarded fetch (ADR-033, ADR-086).
      provide: ATTESTATION_STATUS_FETCH,
      useFactory: () => createGuardedFetch({ maxResponseBytes: ATTESTATION_STATUS_MAX_BYTES }),
    },
  ],
})
export class AppAuthModule {}
