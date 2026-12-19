import { type IncomingHttpHeaders } from 'node:http';

import { type INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Whether a realtime handshake comes from a page of another origin.
 *
 * CORS does not cover a WebSocket: a browser opens one to any address and
 * sends the cookies of that address along, so the server is the only one who
 * can look at `Origin` (issue #421). A handshake naming an origin outside the
 * list is refused. One naming none is allowed unless `Sec-Fetch-Site` says
 * another site started it, the same rule `request-origin.ts` applies to a
 * cookie-borne write: a browser leaves `Origin` off a same-origin `GET`, which
 * is what the polling transport's handshake is, and a request with neither
 * header is no browser's and carries no ambient session.
 */
export function refusedHandshakeOrigin(
  headers: IncomingHttpHeaders,
  allowed: ReadonlySet<string>,
): boolean {
  const origin = single(headers.origin);
  if (origin !== undefined) return !allowed.has(origin);
  const site = single(headers['sec-fetch-site']);
  return site === 'cross-site' || site === 'same-site';
}

/** The server and options of the Socket.IO that `IoAdapter` itself is built against. */
type IoServer = ReturnType<IoAdapter['createIOServer']>;
type IoOptions = NonNullable<Parameters<IoAdapter['createIOServer']>[1]>;

/**
 * Socket.IO for the realtime gateway, held to the browser origins the REST
 * API allows (`browserOrigins`).
 *
 * The gateway's decorator is evaluated before the environment is read, so the
 * list cannot live there; this adapter puts it into every server Nest asks it
 * for. Two halves, both needed: `cors` answers the polling transport's
 * cross-origin reads with the list instead of reflecting any origin, and
 * `allowRequest` refuses the handshake itself, which is the only check a
 * WebSocket upgrade ever meets.
 */
export class RealtimeIoAdapter extends IoAdapter {
  private readonly allowed: ReadonlySet<string>;

  constructor(app: INestApplicationContext | object, origins: readonly string[]) {
    super(app);
    this.allowed = new Set(origins);
  }

  override createIOServer(port: number, options?: IoOptions): IoServer {
    const server = super.createIOServer(
      port,
      options === undefined
        ? undefined
        : { ...options, cors: { origin: [...this.allowed], credentials: true } },
    );
    // Set on the engine rather than passed in, so it holds whatever options
    // Nest handed over: engine.io reads it again for every handshake.
    server.engine.opts.allowRequest = (request, callback) => {
      callback(null, !refusedHandshakeOrigin(request.headers, this.allowed));
    };
    return server;
  }
}
