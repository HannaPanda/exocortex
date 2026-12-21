import { randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  APP_ATTESTATION_DEBUG_PACKAGE,
  APP_KEY_ENROLLMENT_CHALLENGE_BYTES,
  APP_KEY_ENROLLMENT_WINDOW_SECONDS,
  attestationExtensionOf,
  findAppClient,
  hashEnrollmentChallenge,
  parseKeyDescription,
  verifyKeyAttestation,
} from '@exocortex/auth';
import {
  ACCOUNT_DELETION_FRESH_SESSION_MINUTES,
  type AppDevice,
  type AppDeviceApprovals,
  type AppDeviceState,
  type AppKeyEnrollmentChallenge,
  type RegisterAppKeyRequest,
  type SetAppDeviceApprovalsRequest,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AuthService } from '../auth/auth.service';
import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

import { AppAttestationRevocationsService } from './app-attestation-revocations.service';
import {
  APP_ATTESTATION_ROOTS,
  APP_RELEASE_SIGNING_DIGESTS,
  type AppAttestationRoots,
  type AppReleaseSigningDigests,
} from './app-attestation-tokens';

const SECOND = 1000;

/** What a device row carries for the settings and the app. */
export const APP_DEVICE_SELECT = {
  id: true,
  clientId: true,
  name: true,
  scopes: true,
  createdAt: true,
  lastUsedAt: true,
  approvalsEnabled: true,
  keyEnrollmentOpenUntil: true,
  lastDecisionAt: true,
  decisionKey: {
    select: {
      securityLevel: true,
      packageName: true,
      createdAt: true,
      deviceLocked: true,
      verifiedBootState: true,
    },
  },
} as const;

interface DeviceRow {
  id: string;
  clientId: string;
  name: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  approvalsEnabled: boolean;
  keyEnrollmentOpenUntil: Date | null;
  lastDecisionAt: Date | null;
  decisionKey: {
    securityLevel: string;
    packageName: string;
    createdAt: Date;
    deviceLocked: boolean | null;
    verifiedBootState: string | null;
  } | null;
}

const LEVELS = ['tee', 'strongbox', 'software'] as const;
const BOOT_STATES = ['verified', 'self_signed', 'unverified', 'failed'] as const;

function approvalsOf(row: DeviceRow, now: Date): AppDeviceApprovals {
  const key = row.decisionKey;
  const open =
    row.approvalsEnabled &&
    row.keyEnrollmentOpenUntil !== null &&
    row.keyEnrollmentOpenUntil.getTime() > now.getTime();
  return {
    enabled: row.approvalsEnabled,
    enrollmentOpenUntil: open ? (row.keyEnrollmentOpenUntil?.toISOString() ?? null) : null,
    key:
      key === null
        ? null
        : {
            securityLevel: LEVELS.find((level) => level === key.securityLevel) ?? 'software',
            packageName: key.packageName,
            registeredAt: key.createdAt.toISOString(),
            deviceLocked: key.deviceLocked,
            verifiedBootState: BOOT_STATES.find((state) => state === key.verifiedBootState) ?? null,
          },
    lastDecisionAt: row.lastDecisionAt === null ? null : row.lastDecisionAt.toISOString(),
  };
}

/** One device as the settings list shows it. */
export function toAppDevice(row: DeviceRow, now = new Date()): AppDevice {
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: findAppClient(row.clientId)?.name ?? row.clientId,
    name: row.name,
    scopes: row.scopes,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
    approvals: approvalsOf(row, now),
  };
}

/** Reads a base64 or base64url value; an empty answer for anything else. */
export function decodeBase64(value: string): Buffer {
  const normal = value.replace(/-/gu, '+').replace(/_/gu, '/');
  return Buffer.from(normal, 'base64');
}

/**
 * Deciding approvals in the app, the half before any decision (issue #438,
 * ADR-140): the switch per device in the browser, and the key the app hands
 * in while the switch's window is open.
 *
 * The switch is the person's, at the browser, with their password: no token
 * reaches it, the app's own least, because a switch an app could set would
 * be the app deciding that it may decide. Switching on opens a window of
 * `APP_KEY_ENROLLMENT_WINDOW_SECONDS`; in it the app fetches a one-time
 * challenge, generates its key with that challenge in the Keystore and
 * hands in the attestation chain. The chain is checked against Google's
 * roots, the revocation list, the release app's signing certificate and the
 * per-use unlock; only then is the public key stored. A new key replaces
 * the old only through another switch-on in the browser.
 */
@Injectable()
export class AppApprovalsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(APP_ATTESTATION_ROOTS) private readonly roots: AppAttestationRoots,
    @Inject(APP_RELEASE_SIGNING_DIGESTS) private readonly releaseDigests: AppReleaseSigningDigests,
    private readonly revocations: AppAttestationRevocationsService,
    private readonly settings: SettingsService,
    private readonly passwords: AuthService,
  ) {}

  /** The person's devices, for the settings. */
  async list(userId: string): Promise<AppDevice[]> {
    const rows = await this.prisma.appDevice.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: APP_DEVICE_SELECT,
    });
    const now = new Date();
    return rows.map((row) => toAppDevice(row, now));
  }

  /**
   * The switch, from the browser only. On: password (or a fresh sign-in for
   * an account without one), a configured release fingerprint unless the
   * development switch allows the debug build, and a revocation list young
   * enough to check a key against; then the window opens. Off: the key and
   * every open challenge go, and nothing more is decided on this device.
   */
  async setApprovals(input: {
    userId: string;
    sessionId: string;
    credential: ExocortexCredential | undefined;
    headers: Record<string, string | string[] | undefined>;
    deviceId: string;
    request: SetAppDeviceApprovalsRequest;
  }): Promise<AppDevice> {
    if (input.credential !== 'session') {
      throw new AppError(
        'app_approvals_browser_only',
        'Approvals in the app are switched by the person signed in at the browser, never with a token',
      );
    }
    const device = await this.prisma.appDevice.findFirst({
      where: { id: input.deviceId, userId: input.userId, revokedAt: null },
      select: { id: true },
    });
    if (device === null) throw AppError.notFound('App device');
    const now = new Date();

    if (!input.request.enabled) {
      await this.prisma.$transaction(async (tx) => {
        await tx.appDevice.update({
          where: { id: device.id },
          data: {
            approvalsEnabled: false,
            keyEnrollmentOpenUntil: null,
            keyEnrollmentChallengeHash: null,
            keyEnrollmentChallengeExpiresAt: null,
          },
        });
        await tx.appDeviceKey.deleteMany({ where: { deviceId: device.id } });
        await tx.appDecisionChallenge.deleteMany({ where: { deviceId: device.id } });
      });
      this.logger.info('Approvals in the app switched off', {
        userId: input.userId,
        appDeviceId: device.id,
      });
      return this.one(device.id);
    }

    await this.confirmPerson(input);
    const settings = await this.settings.get();
    if (this.releaseDigests.length === 0 && !settings['apps.debugAttestationAllowed']) {
      throw new AppError(
        'app_attestation_fingerprint_missing',
        'The release app’s signing certificate is not configured on this deployment',
      );
    }
    // Fails here rather than in the app a minute later: without a list no
    // key can be checked.
    await this.revocations.current(now);

    await this.prisma.appDevice.update({
      where: { id: device.id },
      data: {
        approvalsEnabled: true,
        approvalsEnabledAt: now,
        keyEnrollmentOpenUntil: new Date(
          now.getTime() + APP_KEY_ENROLLMENT_WINDOW_SECONDS * SECOND,
        ),
        keyEnrollmentChallengeHash: null,
        keyEnrollmentChallengeExpiresAt: null,
      },
    });
    this.logger.info('Approvals in the app switched on; key window open', {
      userId: input.userId,
      appDeviceId: device.id,
    });
    return this.one(device.id);
  }

  /** What the app reads about itself. */
  async state(deviceId: string): Promise<AppDeviceState> {
    const row = await this.prisma.appDevice.findUnique({
      where: { id: deviceId },
      select: APP_DEVICE_SELECT,
    });
    if (row === null) throw AppError.notFound('App device');
    return { deviceId: row.id, approvals: approvalsOf(row, new Date()) };
  }

  /**
   * A one-time challenge for the key the app is about to generate. Only
   * while the window the browser opened is; each call replaces the last.
   */
  async enrollmentChallenge(deviceId: string): Promise<AppKeyEnrollmentChallenge> {
    const now = new Date();
    const bytes = randomBytes(APP_KEY_ENROLLMENT_CHALLENGE_BYTES);
    const device = await this.prisma.appDevice.findUnique({
      where: { id: deviceId },
      select: { approvalsEnabled: true, keyEnrollmentOpenUntil: true, revokedAt: true },
    });
    if (device === null || device.revokedAt !== null) {
      throw new AppError('app_device_revoked', 'This device is signed out');
    }
    if (!device.approvalsEnabled) throw approvalsOff();
    const until = device.keyEnrollmentOpenUntil;
    if (until === null || until.getTime() <= now.getTime()) throw enrollmentClosed();
    const updated = await this.prisma.appDevice.updateMany({
      where: { id: deviceId, approvalsEnabled: true, keyEnrollmentOpenUntil: { gt: now } },
      data: {
        keyEnrollmentChallengeHash: hashEnrollmentChallenge(bytes),
        keyEnrollmentChallengeExpiresAt: until,
      },
    });
    if (updated.count !== 1) throw enrollmentClosed();
    return { challenge: bytes.toString('base64url'), expiresAt: until.toISOString() };
  }

  /**
   * The key, handed in as its attestation chain. The challenge is spent by
   * the first attempt, right or wrong, before anything else is asked; then
   * the revocation list, then the chain. Only a key that passes is stored,
   * replacing the device's old one, and the window closes.
   */
  async registerKey(deviceId: string, request: RegisterAppKeyRequest): Promise<AppDeviceState> {
    const chain = request.certificateChain.map(decodeBase64);
    const challenge = challengeOf(chain[0]);
    const now = new Date();

    // Claimed first: whatever follows, this challenge answers no second time.
    const claimed = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        {
          approvalsEnabled: boolean;
          revokedAt: Date | null;
          keyEnrollmentOpenUntil: Date | null;
          keyEnrollmentChallengeHash: string | null;
          keyEnrollmentChallengeExpiresAt: Date | null;
        }[]
      >`SELECT "approvalsEnabled", "revokedAt", "keyEnrollmentOpenUntil",
               "keyEnrollmentChallengeHash", "keyEnrollmentChallengeExpiresAt"
          FROM "app_device" WHERE "id" = ${deviceId} FOR UPDATE`;
      const row = locked[0];
      if (row === undefined || row.revokedAt !== null) return 'revoked' as const;
      await tx.appDevice.update({
        where: { id: deviceId },
        data: { keyEnrollmentChallengeHash: null, keyEnrollmentChallengeExpiresAt: null },
      });
      if (!row.approvalsEnabled) return 'off' as const;
      if (
        row.keyEnrollmentOpenUntil === null ||
        row.keyEnrollmentOpenUntil.getTime() <= now.getTime() ||
        row.keyEnrollmentChallengeHash === null ||
        row.keyEnrollmentChallengeExpiresAt === null ||
        row.keyEnrollmentChallengeExpiresAt.getTime() <= now.getTime()
      ) {
        return 'closed' as const;
      }
      if (challenge === null) return 'format' as const;
      return row.keyEnrollmentChallengeHash === hashEnrollmentChallenge(challenge)
        ? ('ok' as const)
        : ('challenge' as const);
    });
    if (claimed === 'revoked')
      throw new AppError('app_device_revoked', 'This device is signed out');
    if (claimed === 'off') throw approvalsOff();
    if (claimed === 'closed') throw enrollmentClosed();
    if (claimed !== 'ok' || challenge === null) throw attestationInvalid(claimed);

    const revocations = await this.revocations.current(now);
    const settings = await this.settings.get();
    const verdict = verifyKeyAttestation(chain, {
      trustedRoots: this.roots,
      challenge,
      isRevoked: (serial) => revocations.revoked.has(serial),
      releaseSigningDigests: this.releaseDigests,
      allowDebugBuild: settings['apps.debugAttestationAllowed'],
      now,
    });
    if (!verdict.ok) {
      this.logger.info('App key refused', { appDeviceId: deviceId, reason: verdict.reason });
      if (verdict.reason === 'fingerprint_missing') {
        throw new AppError(
          'app_attestation_fingerprint_missing',
          'The release app’s signing certificate is not configured on this deployment',
        );
      }
      throw attestationInvalid(verdict.reason);
    }

    const { key } = verdict;
    // The development switch may have gone off while the chain was checked;
    // a debug key is stored only while it is still on (read past the cache).
    if (key.packageName === APP_ATTESTATION_DEBUG_PACKAGE) {
      const stored = await this.prisma.setting.findUnique({
        where: { key: 'apps.debugAttestationAllowed' },
        select: { value: true },
      });
      if (stored?.value !== true) throw attestationInvalid('package');
    }
    await this.prisma.$transaction(async (tx) => {
      // Only onto a device that is still switched on and signed in: a
      // switch-off or a revocation during the check wins.
      const live = await tx.appDevice.updateMany({
        where: { id: deviceId, revokedAt: null, approvalsEnabled: true },
        data: { keyEnrollmentOpenUntil: null },
      });
      if (live.count !== 1) throw approvalsOff();
      const data = {
        publicKey: Uint8Array.from(key.publicKeySpki),
        securityLevel: key.securityLevel,
        packageName: key.packageName,
        attestationVersion: key.attestationVersion,
        keyMintVersion: key.keyMintVersion,
        rootTrusted: key.rootTrusted,
        deviceLocked: key.deviceLocked,
        verifiedBootState: key.verifiedBootState,
        osPatchLevel: key.osPatchLevel,
        createdAt: now,
      };
      await tx.appDeviceKey.upsert({
        where: { deviceId },
        create: { deviceId, ...data },
        update: data,
      });
      // Challenges issued for the old key are of no use to the new one.
      await tx.appDecisionChallenge.deleteMany({ where: { deviceId } });
    });
    this.logger.info('App key registered', {
      appDeviceId: deviceId,
      securityLevel: key.securityLevel,
      packageName: key.packageName,
    });
    return this.state(deviceId);
  }

  private async one(deviceId: string): Promise<AppDevice> {
    const row = await this.prisma.appDevice.findUniqueOrThrow({
      where: { id: deviceId },
      select: APP_DEVICE_SELECT,
    });
    return toAppDevice(row);
  }

  /**
   * The password, as for deleting the account (ADR-131); an account without
   * one confirms with a sign-in younger than ten minutes instead.
   */
  private async confirmPerson(input: {
    userId: string;
    sessionId: string;
    headers: Record<string, string | string[] | undefined>;
    request: SetAppDeviceApprovalsRequest;
  }): Promise<void> {
    const hasPassword =
      (await this.prisma.account.count({
        where: { userId: input.userId, providerId: 'credential', password: { not: null } },
      })) > 0;
    if (hasPassword) {
      const password = input.request.password;
      const ok =
        password !== undefined && (await this.passwords.verifyPassword(input.headers, password));
      if (!ok) {
        throw new AppError('app_approvals_password_invalid', 'The password is not correct');
      }
      return;
    }
    const session = await this.prisma.session.findUnique({
      where: { id: input.sessionId },
      select: { createdAt: true },
    });
    const freshSince = Date.now() - ACCOUNT_DELETION_FRESH_SESSION_MINUTES * 60_000;
    if (session === null || session.createdAt.getTime() < freshSince) {
      throw new AppError('app_approvals_reauth_required', 'Sign in again to switch approvals on');
    }
  }
}

/** The challenge the leaf's attestation record carries, or null when there is none to read. */
function challengeOf(leaf: Uint8Array | undefined): Uint8Array | null {
  if (leaf === undefined) return null;
  try {
    const record = attestationExtensionOf(leaf);
    return record === null ? null : parseKeyDescription(record).challenge;
  } catch {
    // Not DER the reader understands (`DerError`) or not a certificate at
    // all: no challenge to compare, which the verdict reports as `format`.
    return null;
  }
}

function approvalsOff(): AppError {
  return new AppError('app_approvals_off', 'Approvals in the app are switched off for this device');
}

function enrollmentClosed(): AppError {
  return new AppError(
    'app_key_enrollment_closed',
    'No window to hand in a key is open; switch approvals on again in the browser',
  );
}

function attestationInvalid(reason: string): AppError {
  return new AppError('app_attestation_invalid', 'The key’s attestation does not hold', { reason });
}
