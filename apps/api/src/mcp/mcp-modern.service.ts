import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import { type FastifyReply } from 'fastify';

import { type ApiEnv } from '@exocortex/config';
import { type Logger } from '@exocortex/logger';
import {
  clientLabelFrom,
  JSON_RPC_ERROR_CODES,
  type JsonRpcErrorResponse,
  type JsonRpcRequest,
  type JsonRpcResponse,
  listenFilterOf,
  type McpRequestHandler,
  MODERN_PROTOCOL_VERSION,
  modernClientInfo,
  type ModernHeaders,
  refuseModernRequest,
  type ToolSurface,
} from '@exocortex/mcp-tools';

import { API_ENV, LOGGER } from '../common/logger.provider';

import { type McpCaller, type McpNarrowing, McpService } from './mcp.service';
import { McpStreamsService } from './mcp-streams.service';
import {
  type ModernClient,
  modernClientKey,
  RedisSessionStore,
  SESSION_STORE,
  type SessionStore,
  workSessionId,
} from './work-session';

/** A header that arrives once, or not at all. */
export type HeaderValue = string | string[] | undefined;

export interface ModernCall {
  caller: McpCaller;
  surface: ToolSurface;
  narrowing: McpNarrowing | undefined;
  headers: Record<string, HeaderValue>;
  body: unknown;
  message: JsonRpcRequest;
  reply: FastifyReply;
  /** The credential's name on the revocation channel, if it has one. */
  credentialId: string | undefined;
  /** Runs a message and logs it, exactly as for the older revisions. */
  dispatch: (handler: McpRequestHandler) => Promise<JsonRpcResponse | null>;
  tooManyStreams: () => void;
}

/**
 * Protocol revision 2026-07-28 over HTTP (issue #444, ADR-150).
 *
 * What differs from the handshake revisions is the envelope: the headers that
 * repeat the body, the status codes a client reads the era from, no session
 * id in either direction, and the notification stream as the answer to a POST.
 * Every tool, the confirmation gate, the journal and the count are the same
 * handler the older revisions get.
 */
@Injectable()
export class McpModernService implements OnModuleDestroy {
  private readonly sessions: SessionStore;

  constructor(
    private readonly mcp: McpService,
    private readonly streams: McpStreamsService,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(API_ENV) env: ApiEnv,
    @Optional() @Inject(SESSION_STORE) sessions?: SessionStore,
  ) {
    this.sessions = sessions ?? new RedisSessionStore(env.REDIS_URL);
  }

  async onModuleDestroy(): Promise<void> {
    await this.sessions.close();
  }

  async handle(call: ModernCall): Promise<void> {
    const { caller, message, reply, surface } = call;
    if (Array.isArray(call.body)) {
      this.send(reply, 400, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: JSON_RPC_ERROR_CODES.invalidRequest,
          message: 'This protocol revision has no batches',
        },
      });
      return;
    }
    // Over HTTP a client has nothing to notify of: it cancels by hanging up.
    if (message.id === undefined || message.id === null) {
      void reply.status(202).send();
      return;
    }
    const refused = refuseModernRequest(message, modernHeaders(call.headers));
    if (refused !== null) {
      this.send(reply, 400, refused);
      return;
    }

    const client: ModernClient = {
      userId: caller.session.userId,
      credentialId: `${caller.kind}:${caller.credentialId}`,
      endpoint: call.narrowing === undefined ? surface : `${surface}:narrowed`,
      label: clientLabelFrom(modernClientInfo(message)),
    };
    const sessionId = await workSessionId(this.sessions, client, this.logger);
    const handler = await this.mcp.createHandler(caller, surface, sessionId, call.narrowing);

    if (message.method === 'subscriptions/listen') {
      await this.listen(call, client, handler);
      return;
    }

    const response = await call.dispatch(handler);
    if (response === null) {
      void reply.status(202).send();
      return;
    }
    if (message.method === 'tools/list' && 'result' in response) {
      // Not awaited, for the reason the older revisions do not (issue #391).
      void this.streams.rememberToolList(
        client.userId,
        modernClientKey(client),
        handler.toolListFingerprint,
      );
    }
    const unknownMethod =
      'error' in response && response.error.code === JSON_RPC_ERROR_CODES.methodNotFound;
    this.send(reply, unknownMethod ? 404 : 200, response);
  }

  private async listen(
    call: ModernCall,
    client: ModernClient,
    handler: McpRequestHandler,
  ): Promise<void> {
    const asked = listenFilterOf(call.message, {
      toolsListChanged: true,
      // The surfaces without resources have none to watch either.
      resources: call.surface === 'mcp' && call.narrowing === undefined,
    });
    if ('refused' in asked) {
      this.send(call.reply, 400, asked.refused);
      return;
    }
    const opened = await this.streams.openListenStream({
      userId: client.userId,
      credentialId: call.credentialId,
      clientKey: modernClientKey(client),
      requestId: call.message.id ?? null,
      filter: asked.filter,
      reply: call.reply,
      toolListFingerprint: handler.toolListFingerprint,
    });
    if (!opened) call.tooManyStreams();
  }

  private send(
    reply: FastifyReply,
    status: number,
    body: JsonRpcResponse | JsonRpcErrorResponse,
  ): void {
    void reply
      .status(status)
      .header('content-type', 'application/json')
      .header('mcp-protocol-version', MODERN_PROTOCOL_VERSION)
      .send(body);
  }
}

/** The one value of a header, or `undefined` when it is absent. */
export function headerValue(value: HeaderValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function modernHeaders(headers: Record<string, HeaderValue>): ModernHeaders {
  return {
    protocolVersion: headerValue(headers['mcp-protocol-version']),
    method: headerValue(headers['mcp-method']),
    name: headerValue(headers['mcp-name']),
  };
}
