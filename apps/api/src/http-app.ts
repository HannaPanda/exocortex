import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyMultipart from '@fastify/multipart';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { errorCodes as fastifyErrorCodes, type FastifyInstance } from 'fastify';

import {
  isOAuthClientRegistrationPath,
  OAUTH_CLIENT_REGISTRATION_MAX_BYTES,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { TELEGRAM_WEBHOOK_MAX_BYTES } from '@exocortex/contracts';
import { createCorrelationId, type Logger } from '@exocortex/logger';

import { AuthService } from './auth/auth.service';
import { routedPathOf } from './auth/request-path';
import { TELEGRAM_WEBHOOK_PATH } from './channels/telegram-webhook.controller';
import { browserOrigins } from './common/browser-origins';
import {
  CORRELATION_HEADER,
  enterRequestContext,
  readAgentSessionHeaders,
  readAutomationOriginHeader,
  readWorkflowOriginHeader,
} from './common/correlation';
import { API_ENV, LOGGER } from './common/logger.provider';
import { installHttpTracing } from './common/tracing';
import { RealtimeIoAdapter } from './realtime/realtime-io.adapter';

/**
 * The HTTP layer of the API, apart from the process around it.
 *
 * `main.ts` builds the application with this and then listens; the response
 * audit (`security/response-contracts.integration.test.ts`, issue #220) builds
 * it with this and then injects requests. Keeping both on one function is the
 * point: a test that probed an application wired differently from the one on
 * the port -- without the correlation context, the MCP body parser or the
 * guard in front of /docs -- would be proving something about a server that
 * does not exist.
 */
export function createApiAdapter(): FastifyAdapter {
  return new FastifyAdapter({
    // The API always runs behind exactly one reverse proxy: nginx, on this
    // host, reaching it over loopback. Trusting the peer address is what makes
    // `request.ip` the caller's address instead of a value the caller picked.
    //
    // `true` trusted the whole chain and took the *leftmost* `X-Forwarded-For`
    // entry as the client address, which is caller-controlled. Every per-IP
    // rate limit in Better Auth was therefore reset by sending a different fake
    // address, which is unlimited password guessing against `/sign-in/email`.
    //
    // The hop count that replaced it (`trustProxy: 1`) no longer works:
    // Fastify 5.12 made a numeric `trustProxy` fail closed, because counting
    // hops never validates who the immediate peer is. A number now trusts
    // nothing, `request.ip` falls back to the socket address, and every per-IP
    // limit would key on nginx -- one bucket for the whole internet. Naming the
    // address instead is what the number was standing in for and is strictly
    // stronger: the peer has to be loopback before any forwarded header is
    // read at all, and the chain is then read from the right.
    trustProxy: 'loopback',
    bodyLimit: 8 * 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
  });
}

/** Hooks, parsers, plugins and CORS: everything between the socket and Nest. */
export async function configureApiHttp(app: NestFastifyApplication): Promise<void> {
  const env = app.get<ApiEnv>(API_ENV);
  const logger = app.get<Logger>(LOGGER);

  const fastify = app.getHttpAdapter().getInstance() as FastifyInstance;

  // Correlation ids are assigned before anything else runs, so every log line
  // and every enqueued job of a request can be traced back to it.
  fastify.addHook('onRequest', (request, reply, done) => {
    const incoming = request.headers[CORRELATION_HEADER];
    const correlationId =
      typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 100
        ? incoming
        : createCorrelationId();
    void reply.header(CORRELATION_HEADER, correlationId);
    enterRequestContext({
      correlationId,
      // Provenance travels in headers so no tool has to know it exists
      // (ADR-022). Read here, next to the correlation id, because both answer
      // "where did this write come from" at different scales.
      agentSession: readAgentSessionHeaders(
        request.headers as Record<string, string | string[] | undefined>,
      ),
      // Read here too, and confirmed by `SessionGuard`: unlike the two above
      // this one is acted on, so it counts only when a service token carried
      // it (issue #50, ADR-024).
      automation: readAutomationOriginHeader(
        request.headers as Record<string, string | string[] | undefined>,
      ),
      // The same, for a workflow node's write (issue #161).
      workflow: readWorkflowOriginHeader(
        request.headers as Record<string, string | string[] | undefined>,
      ),
    });
    done();
  });

  installHttpTracing(fastify);

  // The Telegram webhook (issue #211, ADR-134) is public and only ever
  // carries one short message, so its body is capped far below the API's
  // 8 MiB before a byte of it is read. Telegram always sends a length; a call
  // without one is not Telegram.
  fastify.addHook('onRequest', (request, reply, done) => {
    if (request.method !== 'POST' || routedPathOf(request) !== TELEGRAM_WEBHOOK_PATH) {
      done();
      return;
    }
    const length = Number(request.headers['content-length'] ?? Number.NaN);
    if (!Number.isFinite(length) || length > TELEGRAM_WEBHOOK_MAX_BYTES) {
      void reply.code(413).send({
        code: 'payload_too_large',
        message: 'The webhook body is too large',
        correlationId: reply.getHeader(CORRELATION_HEADER),
      });
      return;
    }
    done();
  });

  // Open OAuth client registration (issue #421) takes a body of a few hundred
  // bytes, so it is capped far below the API's 8 MiB before a byte of it is
  // read. The path is judged the way the auth relay resolves it, which is the
  // path Better Auth routes by. Behind nginx every body arrives with a length,
  // so a request without one is refused rather than read to find out. The
  // fields inside are bounded once parsed, in `AuthService`.
  fastify.addHook('onRequest', (request, reply, done) => {
    if (
      request.method !== 'POST' ||
      !isOAuthClientRegistrationPath(new URL(request.url, 'http://api.invalid').pathname)
    ) {
      done();
      return;
    }
    const declared = request.headers['content-length'];
    const length = Number(declared ?? Number.NaN);
    if (declared === undefined || !Number.isFinite(length)) {
      void reply.code(411).send({
        error: 'invalid_request',
        error_description: 'A client registration must declare its length',
      });
      return;
    }
    if (length > OAUTH_CLIENT_REGISTRATION_MAX_BYTES) {
      void reply.code(413).send({
        error: 'invalid_client_metadata',
        error_description: `A client registration may be at most ${String(OAUTH_CLIENT_REGISTRATION_MAX_BYTES)} bytes`,
      });
      return;
    }
    done();
  });

  // CORS for the MCP endpoint, which needs different rules than the rest of
  // the API and must therefore be answered before the global CORS middleware
  // sees the request.
  //
  // `*` is safe here and nowhere else: `/api/mcp` refuses cookie sessions
  // outright and authenticates by bearer token only, so a cross-origin caller
  // has nothing ambient to ride on -- it must present a credential the user
  // handed it. `WWW-Authenticate` is exposed because that header is how a
  // client discovers the authorization server after a 401.
  fastify.addHook('onRequest', (request, reply, done) => {
    if (!routedPathOf(request).startsWith('/api/mcp')) {
      done();
      return;
    }
    void reply.header('access-control-allow-origin', '*');
    void reply.header('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    void reply.header(
      'access-control-allow-headers',
      'authorization, content-type, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name',
    );
    void reply.header('access-control-expose-headers', 'WWW-Authenticate, Mcp-Session-Id');
    void reply.header('access-control-max-age', '86400');
    if (request.method === 'OPTIONS') {
      void reply.status(204).send();
      return;
    }
    done();
  });

  // The MCP endpoint reads its body as JSON whatever the declared type.
  // ChatGPT's connector check posts to it with a content type Fastify has no
  // parser for (it is not `application/json`), and the 415 Fastify answered
  // with came before authentication and before the JSON-RPC handler, so the
  // check failed and ChatGPT reported that the connection could not be
  // verified. Everywhere else an unknown type is still refused with 415.
  fastify.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    if (!routedPathOf(request).startsWith('/api/mcp')) {
      done(new fastifyErrorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE(request.headers['content-type']));
      return;
    }
    logger.info('MCP body without a JSON content type', {
      contentType: request.headers['content-type'] ?? null,
    });
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim().length === 0) {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(text) as unknown);
    } catch {
      // Not JSON: the handler answers it as an invalid JSON-RPC request,
      // after authentication, which is what a client probing us expects.
      done(null, undefined);
    }
  });

  await fastify.register(fastifyHelmet, {
    contentSecurityPolicy: false, // The API serves JSON; the web app sets its own CSP.
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await fastify.register(fastifyCookie);
  await fastify.register(fastifyMultipart, {
    limits: { fileSize: env.MAX_UPLOAD_BYTES, files: 1, fields: 5 },
  });

  // The browser talks to the API through the same origin in production; the
  // explicit allow list exists for local development on a separate port. The
  // realtime channel's handshake is held to the same list (issue #421).
  const origins = browserOrigins(env);
  app.useWebSocketAdapter(new RealtimeIoAdapter(app, origins));
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'x-correlation-id'],
  });

  // Swagger is mounted straight onto Fastify, so none of Nest's guards see it:
  // `SessionGuard` never runs for /docs. Until now the HTTP basic auth in front
  // of the deployment was the only thing keeping the full API surface -- 57
  // paths, their payload shapes and their error codes -- from being world
  // readable, which makes removing that basic auth a bigger step than it looks.
  // This hook applies the same session check the rest of the API uses.
  const authService = app.get(AuthService);
  fastify.addHook('onRequest', async (request, reply) => {
    // By the route that answers, like every other decision by path (issue
    // #420): the router decodes the path before it matches it.
    if (!routedPathOf(request).startsWith('/docs')) return;
    const headers = request.headers as Record<string, string | string[] | undefined>;
    const session = await authService.verifySession(headers);
    if (session !== null) return;
    void reply.code(401).send({
      code: 'unauthenticated',
      message: 'Sign in to read the API documentation',
      correlationId: reply.getHeader(CORRELATION_HEADER),
    });
  });
}

/**
 * The OpenAPI document, built from the `@ApiOkResponse` declarations. Every
 * response schema in it is the zod contract rendered with `io: 'output'`, so
 * an object in it is closed: that is what the response audit compares real
 * answers against.
 */
export function buildOpenApiDocument(app: NestFastifyApplication): OpenAPIObject {
  const openApi = new DocumentBuilder()
    .setTitle('eXocortex API')
    .setDescription(
      'REST API of the eXocortex workspace. All error responses use the shared ' +
        'ApiErrorResponse shape: { code, message, details?, correlationId }.',
    )
    .setVersion('0.1.0')
    .addCookieAuth('exocortex.session_token')
    .build();
  return SwaggerModule.createDocument(app, openApi);
}
