import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiExcludeEndpoint, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type FastifyReply } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AppAuthorizationParams,
  appAuthorizationParamsSchema,
  type AppAuthorizationPreview,
  appAuthorizationPreviewSchema,
  type AppAuthorizeRequest,
  appAuthorizeRequestSchema,
  type AppAuthorizeResponse,
  appAuthorizeResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession, Public } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AppAuthService, AppOAuthError } from './app-auth.service';

/**
 * Only the person, signed in at the browser, lets an app in (issue #434):
 * never a token, an app's own included, and never an agent. The consent page
 * is the one place this route is called from.
 */
function assertBrowser(request: AuthenticatedRequest): void {
  if (request.exocortexCredential !== 'session') {
    throw new AppError(
      'app_authorization_browser_only',
      'An app is let in by a person signed in at the browser',
    );
  }
}

/** The body of an OAuth endpoint: form-encoded or JSON, an object either way. */
function formOf(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** RFC 6749 §5.1: token answers are never cached. */
function noStore(reply: FastifyReply): void {
  void reply.header('cache-control', 'no-store');
  void reply.header('pragma', 'no-cache');
}

/**
 * Sign-in for the native apps (issue #434, ADR-138).
 *
 * Two halves. The consent page calls `authorization` with the person's
 * browser session: first to show what is asked, then to say yes. The app
 * calls `token` and `revoke` without a session, as OAuth's public client:
 * those two speak RFC 6749 and RFC 7009 on the wire, which is why they
 * answer through the reply rather than the API's error envelope.
 */
@ApiTags('auth')
@Controller('api/app-auth')
export class AppAuthController {
  constructor(private readonly appAuth: AppAuthService) {}

  @Get('authorization')
  @ApiOkResponse({ schema: openApiResponseSchema(appAuthorizationPreviewSchema) })
  preview(
    @Req() request: AuthenticatedRequest,
    @Query(zodPipe(appAuthorizationParamsSchema)) query: AppAuthorizationParams,
  ): AppAuthorizationPreview {
    assertBrowser(request);
    return this.appAuth.preview(query);
  }

  @Post('authorization')
  @ApiBody({ schema: openApiSchema(appAuthorizeRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(appAuthorizeResponseSchema) })
  @HttpCode(200)
  async authorize(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(appAuthorizeRequestSchema)) body: AppAuthorizeRequest,
  ): Promise<AppAuthorizeResponse> {
    assertBrowser(request);
    return this.appAuth.authorize(session.userId, body);
  }

  @Public()
  @Post('token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiExcludeEndpoint()
  async token(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    noStore(reply);
    try {
      void reply.status(200).send(await this.appAuth.token(formOf(body)));
    } catch (error) {
      if (!(error instanceof AppOAuthError)) throw error;
      void reply.status(400).send({ error: error.error, error_description: error.description });
    }
  }

  @Public()
  @Post('revoke')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiExcludeEndpoint()
  async revoke(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    noStore(reply);
    try {
      await this.appAuth.revokeToken(formOf(body));
      void reply.status(200).send({});
    } catch (error) {
      if (!(error instanceof AppOAuthError)) throw error;
      void reply.status(400).send({ error: error.error, error_description: error.description });
    }
  }
}
