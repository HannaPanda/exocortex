import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type FastifyRequest } from 'fastify';

import {
  API_TOKEN_PREFIX,
  APP_ACCESS_TOKEN_PREFIX,
  hashApiToken,
  hashAppSecret,
  looksLikeAppSecret,
  type PageScopeRestriction,
  readBearerToken,
  SERVICE_TOKEN_PREFIX,
  type VerifiedSession,
  verifyServiceToken,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { FOREIGN_ORIGINS_HEADER, parseForeignOrigins } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import {
  clearAutomationOrigin,
  setConfinedWorkspace,
  setPageScopeRestriction,
  setRequestAiRun,
  setRequestForeignOrigins,
  setRequestUser,
} from '../common/correlation';
import { isHttpContext } from '../common/http-context';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform.module';

import {
  API_TOKEN_CREDENTIAL_SELECT,
  assertApiTokenUsable,
  pageScopesOf,
} from './api-token-credential';
import { AuthService } from './auth.service';
import { refusedCrossOriginWrite, trustedOrigins } from './request-origin';

export const IS_PUBLIC_ROUTE = 'exocortex:isPublicRoute';

/** Marks a route as reachable without a session (health checks, auth routes). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_ROUTE, true);

/** Which credential kind authenticated the current request. */
export type ExocortexCredential = 'session' | 'api_token' | 'service_token' | 'app_token';

export interface AuthenticatedRequest extends FastifyRequest {
  exocortexSession?: VerifiedSession;
  /** The built-in AI service uses this to know whether tools are allowed. */
  exocortexCredential?: ExocortexCredential;
  /**
   * Scopes of the `exo_` token that authenticated this request, if any. A cookie
   * session and a service token carry the full authority of their user and set
   * nothing here; `TokenScopeGuard` only narrows persistent API tokens.
   */
  exocortexTokenScopes?: readonly string[];
  /**
   * The pages this credential is confined to, if any (issue #83, ADR-044).
   * Mirrored onto the request for the same reason as the scopes above: a guard
   * or an interceptor can read it without reaching into async storage.
   */
  exocortexPageScopes?: PageScopeRestriction;
  /**
   * The row of the `exo_` token behind this request, if one is. An upload
   * ticket (ADR-064) records it so redeeming the ticket can re-check that
   * token rather than trusting what it could do when the ticket was minted.
   */
  exocortexApiTokenId?: string;
  /**
   * The write mode a service token's run is held to (issue #141), read by
   * `TokenScopeGuard`. Unset for every other credential and for `direct`.
   */
  exocortexWriteMode?: 'read_only' | 'propose';
  /**
   * The AI run a service token was minted for (issue #140), when one was.
   * Kept on the request as well as in the request context, so a guard can
   * ask about the run without depending on the context (issue #208).
   */
  exocortexAiRunId?: string;
  /**
   * The signed-in app behind an `exoa_` access token (issue #434, ADR-138),
   * when one is. `TokenScopeGuard` holds such a request to what an app may do.
   */
  exocortexAppDeviceId?: string;
}

/**
 * How often a signed-in app's `lastUsedAt` is written at most. The settings
 * show it to the minute; writing it on every request would turn every read
 * into a write.
 */
const APP_LAST_USED_RESOLUTION_MS = 60_000;

/** A far-future expiry for tokens that never expire (`ApiToken.expiresAt === null`). */
const NEVER_EXPIRES = new Date('2999-01-01T00:00:00.000Z');

interface VerifiedBearer {
  session: VerifiedSession;
  credential: ExocortexCredential;
  /** Only set for `api_token`; see `AuthenticatedRequest.exocortexApiTokenId`. */
  apiTokenId?: string;
  /** Only set for `api_token`; see `AuthenticatedRequest.exocortexTokenScopes`. */
  scopes?: readonly string[];
  /**
   * Set for `api_token`, and for a service token whose run is held to an eval
   * sandbox (issue #146); see `AuthenticatedRequest.exocortexPageScopes`.
   */
  pageScopes?: PageScopeRestriction;
  /** Only set for a service token minted for one AI run (issue #140). */
  aiRunId?: string;
  /** Only set for a service token of a run held to a write mode (issue #141). */
  writeMode?: 'read_only' | 'propose';
  /** Only set for a service token of a run confined to one workspace (issue #143). */
  confinedWorkspaceId?: string;
  /** Only set for `app_token`; see `AuthenticatedRequest.exocortexAppDeviceId`. */
  appDeviceId?: string;
}

/**
 * Global guard: every route requires a valid session unless explicitly marked
 * `@Public()`. Authorization (workspace membership, roles) is a separate layer
 * handled by the policies in `@exocortex/auth`.
 *
 * Accepts three credential kinds, resolved in this order:
 *  1. a Better Auth session cookie (humans, the web app)
 *  2. an `exos_`-prefixed HMAC service token (the worker's tool loop, D3)
 *  3. an `exo_`-prefixed persistent API token (external clients, MCP, D1)
 *  4. an `exoa_`-prefixed access token of a signed-in app (issue #434, ADR-138)
 */
@Injectable()
export class SessionGuard implements CanActivate {
  /**
   * The deployment's own origins, the ones a cookie-authenticated write may
   * come from. Read on the first cookie request, not in the constructor: the
   * guard is built for every context, a WebSocket message's included.
   */
  private ownOrigins: ReadonlySet<string> | null = null;

  constructor(
    private readonly authService: AuthService,
    private readonly reflector: Reflector,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;
    if (!isHttpContext(context)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const headers = request.headers as Record<string, string | string[] | undefined>;

    const cookieSession = await this.authService.verifySession(headers);
    if (cookieSession !== null) {
      if (cookieSession.expiresAt.getTime() <= Date.now()) {
        throw new AppError('session_expired', 'The session has expired');
      }
      // A cookie rides along with whatever a page provokes; a write it
      // authenticates has to come from one of our own pages (request-origin.ts).
      this.ownOrigins ??= trustedOrigins([
        this.env.APP_URL,
        this.env.BETTER_AUTH_URL,
        this.env.PUBLIC_API_URL,
      ]);
      const refused = refusedCrossOriginWrite(request.method, headers, this.ownOrigins);
      if (refused !== null) {
        this.logger.warn('Cookie-authenticated write from another origin refused', {
          method: request.method,
          signal: refused,
        });
        throw AppError.forbidden('A write with a session cookie must come from this deployment');
      }
      request.exocortexSession = cookieSession;
      request.exocortexCredential = 'session';
      setRequestUser(cookieSession.userId);
      clearAutomationOrigin();
      setRequestAiRun(undefined);
      setRequestForeignOrigins([]);
      setConfinedWorkspace(undefined);
      // A browser session is the person themselves and is never confined to a
      // branch. Said explicitly rather than left alone, so a reused context
      // object cannot carry a previous request's confinement.
      setPageScopeRestriction(null);
      return true;
    }

    const bearer = readBearerToken(headers);
    if (bearer === null) {
      throw AppError.unauthenticated('No valid session cookie was provided');
    }

    const {
      session,
      credential,
      scopes,
      pageScopes,
      apiTokenId,
      aiRunId,
      writeMode,
      confinedWorkspaceId,
      appDeviceId,
    } = await this.verifyBearerToken(bearer);
    request.exocortexAppDeviceId = appDeviceId;
    request.exocortexWriteMode = writeMode;
    request.exocortexAiRunId = aiRunId;
    request.exocortexSession = session;
    request.exocortexCredential = credential;
    request.exocortexApiTokenId = apiTokenId;
    request.exocortexTokenScopes = scopes;
    request.exocortexPageScopes = pageScopes;
    setRequestUser(session.userId);
    setPageScopeRestriction(pageScopes ?? null);
    // Set for every bearer, `undefined` included, so a reused context cannot
    // lend one request's run to the next (issue #140).
    setRequestAiRun(aiRunId);
    setConfinedWorkspace(confinedWorkspaceId);
    // The automation origin header is read before authentication runs, because
    // that is where the request context is built. Only the worker may assert
    // it, and a service token is the only way the worker speaks to this API
    // (issue #50, ADR-024) -- so for everybody else it is forgotten here.
    if (credential !== 'service_token') clearAutomationOrigin();
    // The same holds for the run's foreign-text mark (issue #397): only the
    // worker's loop may say what its run has read. It can only add a mark.
    setRequestForeignOrigins(
      credential === 'service_token' ? parseForeignOrigins(headers[FOREIGN_ORIGINS_HEADER]) : [],
    );
    return true;
  }

  private async verifyBearerToken(token: string): Promise<VerifiedBearer> {
    if (token.startsWith(SERVICE_TOKEN_PREFIX)) {
      return this.verifyServiceBearerToken(token);
    }
    if (token.startsWith(API_TOKEN_PREFIX)) {
      return this.verifyApiBearerToken(token);
    }
    if (token.startsWith(APP_ACCESS_TOKEN_PREFIX)) {
      return this.verifyAppBearerToken(token);
    }
    throw new AppError('api_token_invalid', 'Unrecognized bearer token format');
  }

  private async verifyServiceBearerToken(token: string): Promise<VerifiedBearer> {
    if (this.env.SERVICE_TOKEN_SECRET === undefined) {
      throw new AppError('api_token_invalid', 'Service tokens are not configured');
    }

    const result = verifyServiceToken({
      secret: this.env.SERVICE_TOKEN_SECRET,
      token,
      // The API accepts the worker's tool-loop tokens and the ones its own
      // MCP endpoint mints for an OAuth-authenticated client; a
      // `collaboration-write` token is for the Hocuspocus process alone.
      expectedPurpose: ['ai-tools', 'mcp-tools'],
    });
    if (!result.valid) {
      if (result.reason === 'expired') {
        throw new AppError('api_token_expired', 'The service token has expired');
      }
      throw new AppError('api_token_invalid', 'The service token is invalid');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: result.claims.userId },
      select: { id: true, email: true, name: true, emailVerified: true, disabledAt: true },
    });
    if (user === null) {
      throw new AppError('api_token_invalid', 'The service token references an unknown user');
    }
    // A service token is HMAC-signed and therefore not revocable, so unlike a
    // session or an `exo_` token it cannot be taken away when the account is
    // switched off -- it has to be refused on use. The lookup was happening
    // anyway, so this costs one more selected column.
    if (user.disabledAt !== null) {
      throw new AppError('user_disabled', 'This account is disabled');
    }

    return {
      session: {
        userId: user.id,
        sessionId: `service:${result.claims.purpose}`,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        expiresAt: new Date(result.claims.expiresAt),
      },
      credential: 'service_token',
      ...(result.claims.runId === undefined ? {} : { aiRunId: result.claims.runId }),
      ...(result.claims.writeMode === undefined ? {} : { writeMode: result.claims.writeMode }),
      ...(result.claims.workspaceId === undefined
        ? {}
        : { confinedWorkspaceId: result.claims.workspaceId }),
      // An eval attempt's sandbox (issue #146): the same confinement a
      // scoped `exo_` token carries, so no reader needs to know about evals.
      ...(result.claims.pageRootId === undefined
        ? {}
        : {
            pageScopes: {
              tokenId: `run:${result.claims.runId ?? 'unknown'}`,
              declared: true,
              scopes: [{ documentId: result.claims.pageRootId, scope: 'SUBTREE' as const }],
            },
          }),
    };
  }

  private async verifyApiBearerToken(token: string): Promise<VerifiedBearer> {
    const apiToken = await this.prisma.apiToken.findUnique({
      where: { tokenHash: hashApiToken(token) },
      select: API_TOKEN_CREDENTIAL_SELECT,
    });
    if (apiToken === null) {
      throw new AppError('api_token_invalid', 'Unknown API token');
    }
    assertApiTokenUsable(apiToken);

    // Token auth stays a single indexed read on the hot path: the timestamp
    // update happens in the background and a failure here never fails the request.
    void this.prisma.apiToken
      .update({ where: { id: apiToken.id }, data: { lastUsedAt: new Date() } })
      .catch((error: unknown) => {
        this.logger.warn('Failed to update API token lastUsedAt', {
          apiTokenId: apiToken.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      });

    return {
      session: {
        userId: apiToken.user.id,
        sessionId: `token:${apiToken.id}`,
        email: apiToken.user.email,
        name: apiToken.user.name,
        emailVerified: apiToken.user.emailVerified,
        expiresAt: apiToken.expiresAt ?? NEVER_EXPIRES,
      },
      credential: 'api_token',
      apiTokenId: apiToken.id,
      scopes: apiToken.scopes,
      pageScopes: pageScopesOf(apiToken),
    };
  }

  /**
   * An access token of a signed-in app (issue #434, ADR-138). One indexed
   * read with its device and account, so a revoked device, a locked account
   * and an expired token are all refused on the request after it happened.
   * The token's own row is gone once its device is revoked; the device check
   * is the belt under that.
   */
  private async verifyAppBearerToken(token: string): Promise<VerifiedBearer> {
    if (!looksLikeAppSecret(token, APP_ACCESS_TOKEN_PREFIX)) {
      throw new AppError('api_token_invalid', 'Unknown app token');
    }
    const row = await this.prisma.appAccessToken.findUnique({
      where: { tokenHash: hashAppSecret(token) },
      select: {
        expiresAt: true,
        device: {
          select: {
            id: true,
            revokedAt: true,
            lastUsedAt: true,
            user: {
              select: { id: true, email: true, name: true, emailVerified: true, disabledAt: true },
            },
          },
        },
      },
    });
    if (row === null || row.device.revokedAt !== null) {
      throw new AppError('api_token_invalid', 'Unknown app token');
    }
    if (row.device.user.disabledAt !== null) {
      throw new AppError('user_disabled', 'This account is disabled');
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new AppError('api_token_expired', 'The app token has expired');
    }

    const device = row.device;
    const now = Date.now();
    if (
      device.lastUsedAt === null ||
      now - device.lastUsedAt.getTime() >= APP_LAST_USED_RESOLUTION_MS
    ) {
      void this.prisma.appDevice
        .updateMany({
          where: {
            id: device.id,
            OR: [
              { lastUsedAt: null },
              { lastUsedAt: { lt: new Date(now - APP_LAST_USED_RESOLUTION_MS) } },
            ],
          },
          data: { lastUsedAt: new Date(now) },
        })
        .catch((error: unknown) => {
          this.logger.warn('Failed to update app device lastUsedAt', {
            appDeviceId: device.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        });
    }

    return {
      session: {
        userId: device.user.id,
        sessionId: `app:${device.id}`,
        email: device.user.email,
        name: device.user.name,
        emailVerified: device.user.emailVerified,
        expiresAt: row.expiresAt,
      },
      credential: 'app_token',
      appDeviceId: device.id,
    };
  }
}

/** Injects the verified session into a controller method. */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): VerifiedSession => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.exocortexSession === undefined) {
      throw AppError.unauthenticated('Route is not protected by SessionGuard');
    }
    return request.exocortexSession;
  },
);
