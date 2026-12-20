import { Inject, Injectable } from '@nestjs/common';

import {
  APP_ACCESS_TOKEN_PREFIX,
  APP_ACCESS_TOKEN_TTL_SECONDS,
  APP_AUTHORIZATION_CODE_PREFIX,
  APP_AUTHORIZATION_CODE_TTL_SECONDS,
  APP_OAUTH_SCOPE,
  APP_REFRESH_TOKEN_PREFIX,
  APP_REFRESH_TOKEN_TTL_SECONDS,
  appAuthorizationErrorCode,
  appRedirectWith,
  checkAppAuthorization,
  findAppClient,
  generateAppSecret,
  hashAppSecret,
  looksLikeAppSecret,
  pkceVerifierMatches,
} from '@exocortex/auth';
import {
  type AppAuthorizationParams,
  type AppAuthorizationPreview,
  type AppAuthorizeResponse,
  type AppDeviceListResponse,
  type RevokeAppDeviceResponse,
} from '@exocortex/contracts';
import {
  type AppDeviceRevocationReason,
  type PrismaClient,
  type PrismaTransactionClient,
  revokeAppDevices,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { RealtimeService } from '../realtime/realtime.service';

/** The error codes of RFC 6749 §5.2 this endpoint answers with. */
export type AppOAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'invalid_scope';

/** A refusal at the token or revocation endpoint, in OAuth's own words. */
export class AppOAuthError extends Error {
  constructor(
    readonly error: AppOAuthErrorCode,
    readonly description: string,
  ) {
    super(description);
  }
}

/** The successful token response of RFC 6749 §5.1. */
export interface AppTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** The credential a signed-in app's connections are named by (issue #434). */
export function appCredentialId(deviceId: string): string {
  return `app:${deviceId}`;
}

/** A form field as a string, or null for anything else. */
function field(body: Record<string, unknown>, name: string): string | null {
  const value = body[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const SECOND = 1000;

/**
 * Sign-in for the native apps (issue #434, ADR-138): the consent in the
 * browser, the token endpoint with its two grants, the revocation endpoint,
 * and the person's list of signed-in devices.
 *
 * Every secret is stored as its hash only (`hashAppSecret`). A device is the
 * family: a refresh token used a second time, or a code exchanged a second
 * time, revokes the whole device, and so does the person or the app's own
 * sign-out. Each revocation is published on the revocation channel with the
 * device as its credential (ADR-029), so a connection opened with it ends
 * as well.
 */
@Injectable()
export class AppAuthService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly realtime: RealtimeService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** What the consent page shows before the person decides. */
  preview(params: AppAuthorizationParams): AppAuthorizationPreview {
    const check = checkAppAuthorization(params);
    const client = findAppClient(params.client_id);
    if (!check.ok) {
      return {
        clientName: client?.name ?? null,
        deviceName: null,
        scopes: [],
        problem: check.problem,
        denyRedirect:
          check.redirectUri === null
            ? null
            : appRedirectWith(
                check.redirectUri,
                { error: appAuthorizationErrorCode(check.problem) },
                params.state ?? null,
              ),
      };
    }
    return {
      clientName: check.request.client.name,
      deviceName: check.request.deviceName,
      scopes: check.request.scopes,
      problem: null,
      denyRedirect: appRedirectWith(
        check.request.redirectUri,
        { error: 'access_denied' },
        check.request.state,
      ),
    };
  }

  /**
   * The person's yes, given at the browser: a one-time code for the app,
   * bound to the client, the redirect, the PKCE challenge and the device
   * name. Answers where the browser goes next.
   */
  async authorize(userId: string, params: AppAuthorizationParams): Promise<AppAuthorizeResponse> {
    const check = checkAppAuthorization(params);
    if (!check.ok) {
      throw AppError.validation('The authorization request is not valid', {
        problem: check.problem,
      });
    }
    const { request } = check;
    const code = generateAppSecret(APP_AUTHORIZATION_CODE_PREFIX);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Codes nobody exchanged in time are of no use to anyone.
      await tx.appAuthorizationCode.deleteMany({ where: { userId, expiresAt: { lt: now } } });
      await tx.appAuthorizationCode.create({
        data: {
          codeHash: code.hash,
          userId,
          clientId: request.client.clientId,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          deviceName: request.deviceName,
          scopes: request.scopes,
          expiresAt: new Date(now.getTime() + APP_AUTHORIZATION_CODE_TTL_SECONDS * SECOND),
        },
      });
    });
    this.logger.info('App sign-in approved', { userId, clientId: request.client.clientId });
    return {
      redirectTo: appRedirectWith(request.redirectUri, { code: code.secret }, request.state),
    };
  }

  /** The token endpoint (RFC 6749 §4.1.3 and §6). */
  async token(body: Record<string, unknown>): Promise<AppTokenResponse> {
    const client = findAppClient(field(body, 'client_id'));
    if (client === null) throw new AppOAuthError('invalid_client', 'Unknown client');
    const scope = field(body, 'scope');
    if (scope !== null && scope.split(' ').some((entry) => entry !== APP_OAUTH_SCOPE)) {
      throw new AppOAuthError('invalid_scope', 'Only the app scope can be granted');
    }
    switch (field(body, 'grant_type')) {
      case 'authorization_code':
        return this.exchangeCode(client.clientId, body);
      case 'refresh_token':
        return this.refresh(client.clientId, body);
      case null:
        throw new AppOAuthError('invalid_request', 'grant_type is required');
      default:
        throw new AppOAuthError('unsupported_grant_type', 'Unsupported grant type');
    }
  }

  private async exchangeCode(
    clientId: string,
    body: Record<string, unknown>,
  ): Promise<AppTokenResponse> {
    const code = field(body, 'code');
    const redirectUri = field(body, 'redirect_uri');
    const verifier = field(body, 'code_verifier');
    if (code === null || redirectUri === null || verifier === null) {
      throw new AppOAuthError(
        'invalid_request',
        'code, redirect_uri and code_verifier are required',
      );
    }
    if (!looksLikeAppSecret(code, APP_AUTHORIZATION_CODE_PREFIX)) {
      throw invalidGrant();
    }
    const now = new Date();
    const row = await this.prisma.appAuthorizationCode.findUnique({
      where: { codeHash: hashAppSecret(code) },
    });
    if (row === null) throw invalidGrant();
    // A code is spent by the first attempt, whatever it carries: a wrong
    // verifier gets no second guess. One spent before is a replay, and the
    // device it made is ended with it (RFC 6749 §4.1.2).
    const claimed = await this.prisma.appAuthorizationCode.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: now },
    });
    if (claimed.count === 0) {
      if (row.deviceId !== null) {
        await this.endDevice(row.userId, row.deviceId, 'code_reuse');
      }
      throw invalidGrant();
    }
    if (
      row.clientId !== clientId ||
      row.redirectUri !== redirectUri ||
      row.expiresAt.getTime() <= now.getTime() ||
      !pkceVerifierMatches(verifier, row.codeChallenge)
    ) {
      throw invalidGrant();
    }
    const user = await this.prisma.user.findUnique({
      where: { id: row.userId },
      select: { disabledAt: true },
    });
    if (user === null || user.disabledAt !== null) throw invalidGrant();

    const issued = await this.prisma.$transaction(async (tx) => {
      const device = await tx.appDevice.create({
        data: {
          userId: row.userId,
          clientId: row.clientId,
          name: row.deviceName,
          scopes: row.scopes,
          lastUsedAt: now,
        },
        select: { id: true },
      });
      await tx.appAuthorizationCode.update({
        where: { id: row.id },
        data: { deviceId: device.id },
      });
      return { deviceId: device.id, tokens: await issueTokens(tx, device.id, now) };
    });
    this.logger.info('App signed in', {
      userId: row.userId,
      clientId,
      appDeviceId: issued.deviceId,
    });
    return issued.tokens;
  }

  private async refresh(
    clientId: string,
    body: Record<string, unknown>,
  ): Promise<AppTokenResponse> {
    const token = field(body, 'refresh_token');
    if (token === null) throw new AppOAuthError('invalid_request', 'refresh_token is required');
    if (!looksLikeAppSecret(token, APP_REFRESH_TOKEN_PREFIX)) throw invalidGrant();
    const now = new Date();
    const row = await this.prisma.appRefreshToken.findUnique({
      where: { tokenHash: hashAppSecret(token) },
      select: {
        id: true,
        expiresAt: true,
        rotatedAt: true,
        device: {
          select: {
            id: true,
            userId: true,
            clientId: true,
            revokedAt: true,
            user: { select: { disabledAt: true } },
          },
        },
      },
    });
    if (row === null) throw invalidGrant();
    const { device } = row;
    if (device.clientId !== clientId || device.revokedAt !== null) throw invalidGrant();
    // Rotation: the token is spent the moment it is used. One that was spent
    // already is a copy somebody else holds, so the device ends whichever
    // side presented it (RFC 9700 §4.14.2). Two refreshes racing each other
    // end the same way, because only one of them can have the original.
    const claimed = await this.prisma.appRefreshToken.updateMany({
      where: { id: row.id, rotatedAt: null },
      data: { rotatedAt: now },
    });
    if (row.rotatedAt !== null || claimed.count === 0) {
      await this.endDevice(device.userId, device.id, 'refresh_reuse');
      throw invalidGrant();
    }
    if (row.expiresAt.getTime() <= now.getTime()) {
      await this.endDevice(device.userId, device.id, 'expired');
      throw invalidGrant();
    }
    if (device.user.disabledAt !== null) throw invalidGrant();

    return this.prisma.$transaction(async (tx) => {
      // Sweep what this device no longer needs. A spent refresh token is kept
      // until its own expiry, because it is what recognises a replay.
      await tx.appAccessToken.deleteMany({
        where: { deviceId: device.id, expiresAt: { lt: now } },
      });
      await tx.appRefreshToken.deleteMany({
        where: { deviceId: device.id, expiresAt: { lt: now } },
      });
      return issueTokens(tx, device.id, now);
    });
  }

  /**
   * The revocation endpoint (RFC 7009): the app's own sign-out. Either of the
   * device's tokens ends the whole device. Answers alike whether or not the
   * token was known, as the RFC asks.
   */
  async revokeToken(body: Record<string, unknown>): Promise<void> {
    const client = findAppClient(field(body, 'client_id'));
    if (client === null) throw new AppOAuthError('invalid_client', 'Unknown client');
    const token = field(body, 'token');
    if (token === null) throw new AppOAuthError('invalid_request', 'token is required');
    const device = await this.deviceOfToken(token);
    if (device === null || device.clientId !== client.clientId) return;
    await this.endDevice(device.userId, device.id, 'sign_out');
  }

  private async deviceOfToken(
    token: string,
  ): Promise<{ id: string; userId: string; clientId: string } | null> {
    const select = { device: { select: { id: true, userId: true, clientId: true } } } as const;
    if (looksLikeAppSecret(token, APP_ACCESS_TOKEN_PREFIX)) {
      const row = await this.prisma.appAccessToken.findUnique({
        where: { tokenHash: hashAppSecret(token) },
        select,
      });
      return row?.device ?? null;
    }
    if (looksLikeAppSecret(token, APP_REFRESH_TOKEN_PREFIX)) {
      const row = await this.prisma.appRefreshToken.findUnique({
        where: { tokenHash: hashAppSecret(token) },
        select,
      });
      return row?.device ?? null;
    }
    return null;
  }

  /** The person's signed-in apps, newest first. */
  async listDevices(userId: string): Promise<AppDeviceListResponse> {
    const rows = await this.prisma.appDevice.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        clientId: true,
        name: true,
        scopes: true,
        createdAt: true,
        lastUsedAt: true,
      },
    });
    return {
      devices: rows.map((row) => ({
        id: row.id,
        clientId: row.clientId,
        clientName: findAppClient(row.clientId)?.name ?? row.clientId,
        name: row.name,
        scopes: row.scopes,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
      })),
    };
  }

  /** Signs one app out, from the settings. Another account's device is not found. */
  async revokeDevice(userId: string, deviceId: string): Promise<RevokeAppDeviceResponse> {
    const ended = await this.endDevice(userId, deviceId, 'person');
    if (!ended) throw AppError.notFound('App device');
    return { revoked: true };
  }

  /**
   * Revokes one device of one account and tells every process holding a
   * connection opened with it. Answers whether there was a live device.
   */
  private async endDevice(
    userId: string,
    deviceId: string,
    reason: AppDeviceRevocationReason,
  ): Promise<boolean> {
    const ended = await this.prisma.$transaction((tx) =>
      revokeAppDevices(tx, { userId, deviceId, reason, now: new Date() }),
    );
    if (ended.length === 0) return false;
    this.logger.info('App device revoked', { userId, appDeviceId: deviceId, reason });
    await this.realtime.revoke({
      userId,
      workspaceId: null,
      reason: 'app_device_revoked',
      credentialId: appCredentialId(deviceId),
      correlationId: `app-device-${reason}`,
    });
    return true;
  }
}

function invalidGrant(): AppOAuthError {
  return new AppOAuthError('invalid_grant', 'The grant is invalid, expired or already used');
}

/**
 * A fresh access and refresh token for a device that is still live. The
 * device is touched with a condition on `revokedAt`, so a revocation that
 * landed a moment earlier wins over this issuance instead of being undone
 * by it.
 */
async function issueTokens(
  tx: PrismaTransactionClient,
  deviceId: string,
  now: Date,
): Promise<AppTokenResponse> {
  const live = await tx.appDevice.updateMany({
    where: { id: deviceId, revokedAt: null },
    data: { lastUsedAt: now },
  });
  if (live.count === 0) throw invalidGrant();
  const access = generateAppSecret(APP_ACCESS_TOKEN_PREFIX);
  const refresh = generateAppSecret(APP_REFRESH_TOKEN_PREFIX);
  await tx.appAccessToken.create({
    data: {
      deviceId,
      tokenHash: access.hash,
      expiresAt: new Date(now.getTime() + APP_ACCESS_TOKEN_TTL_SECONDS * SECOND),
    },
  });
  await tx.appRefreshToken.create({
    data: {
      deviceId,
      tokenHash: refresh.hash,
      expiresAt: new Date(now.getTime() + APP_REFRESH_TOKEN_TTL_SECONDS * SECOND),
    },
  });
  return {
    access_token: access.secret,
    token_type: 'Bearer',
    expires_in: APP_ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh.secret,
    scope: APP_OAUTH_SCOPE,
  };
}
