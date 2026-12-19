import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, request, type Server as HttpServer } from 'node:http';
import { type AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { REALTIME_SOCKET_PATH } from '@exocortex/contracts';

import { browserOrigins } from '../common/browser-origins';

import { RealtimeIoAdapter, refusedHandshakeOrigin } from './realtime-io.adapter';

/**
 * The realtime channel accepts a handshake only from the deployment's own
 * pages (issue #421). Proven against a real Socket.IO server built by the
 * adapter, over both transports, because the WebSocket upgrade is the one a
 * browser opens to any address without asking anybody.
 */

const APP = 'https://app.example.test';
const DEV_API = 'http://localhost:3211';
const FOREIGN = 'https://elsewhere.example.test';

let http: HttpServer;
let io: ReturnType<RealtimeIoAdapter['createIOServer']>;
let port: number;

beforeAll(async () => {
  http = createServer();
  const origins = browserOrigins({ APP_URL: `${APP}/`, PUBLIC_API_URL: DEV_API });
  // The gateway's own decorator options, as Nest hands them over: a partial
  // set, which Socket.IO completes with its defaults.
  const gatewayOptions = {
    path: REALTIME_SOCKET_PATH,
    serveClient: false,
    transports: ['websocket', 'polling'],
  } as Parameters<RealtimeIoAdapter['createIOServer']>[1];
  io = new RealtimeIoAdapter(http, origins).createIOServer(0, gatewayOptions);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  port = (http.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    void io.close(() => resolve());
  });
});

interface Answer {
  status: number;
  headers: IncomingMessage['headers'];
}

/** The polling transport's handshake: a plain GET. */
async function pollingHandshake(headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port,
        path: `${REALTIME_SOCKET_PATH}/?EIO=4&transport=polling`,
        headers,
      },
      (response) => {
        response.resume();
        resolve({ status: response.statusCode ?? 0, headers: response.headers });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/** A WebSocket upgrade straight away, as a browser's `new WebSocket` sends it. */
async function websocketHandshake(headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1',
      port,
      path: `${REALTIME_SOCKET_PATH}/?EIO=4&transport=websocket`,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        // A fresh nonce, as a browser sends one with every upgrade.
        'sec-websocket-key': randomBytes(16).toString('base64'),
        ...headers,
      },
    });
    outgoing.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    outgoing.on('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

describe('the realtime handshake', () => {
  it('is accepted from the application origin, with credentials allowed for it alone', async () => {
    const answer = await pollingHandshake({ origin: APP });
    expect(answer.status).toBe(200);
    expect(answer.headers['access-control-allow-origin']).toBe(APP);
    expect(answer.headers['access-control-allow-credentials']).toBe('true');
    expect(await websocketHandshake({ origin: APP })).toBe(101);
  });

  it('is accepted from the second configured origin', async () => {
    expect((await pollingHandshake({ origin: DEV_API })).status).toBe(200);
  });

  it('is accepted without an origin, as a same-origin polling request arrives', async () => {
    expect((await pollingHandshake({})).status).toBe(200);
    expect((await pollingHandshake({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
  });

  it('is refused from a foreign origin on both transports, and nothing is reflected', async () => {
    const answer = await pollingHandshake({ origin: FOREIGN });
    expect(answer.status).toBe(403);
    expect(answer.headers['access-control-allow-origin']).toBeUndefined();
    // engine.io answers a refused upgrade with a 400; what matters is that no 101 came.
    expect(await websocketHandshake({ origin: FOREIGN })).toBe(400);
    expect((await pollingHandshake({ origin: 'null' })).status).toBe(403);
  });

  it('is refused without an origin when the browser says another site started it', async () => {
    expect((await pollingHandshake({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await pollingHandshake({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
  });
});

describe('refusedHandshakeOrigin', () => {
  const allowed = new Set([APP]);

  it('compares the whole origin, not a prefix of it', () => {
    expect(refusedHandshakeOrigin({ origin: APP }, allowed)).toBe(false);
    expect(refusedHandshakeOrigin({ origin: `${APP}.elsewhere.test` }, allowed)).toBe(true);
    expect(refusedHandshakeOrigin({ origin: 'http://app.example.test' }, allowed)).toBe(true);
  });
});
