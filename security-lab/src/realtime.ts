/**
 * The two realtime channels, opened as a client would open them (ADR-008):
 * the application socket (Socket.IO, `/realtime`) and the collaboration
 * socket (Hocuspocus, `/collab`). Both through the gateway, so what is tested
 * is the path a browser takes.
 */
import { HocuspocusProvider } from '@hocuspocus/provider';
import { io, type Socket } from 'socket.io-client';
import * as Y from 'yjs';

import { LAB_ORIGIN } from './lab-constants.mjs';
import { eventually } from './lab-http';

/** The names the gateway emits on (packages/contracts/src/events.ts, revocations.ts). */
export const REALTIME_EVENT = 'exocortex.event';
export const REVOCATION_EVENT = 'exocortex.subscription.revoked';

export interface RecordedSocket {
  socket: Socket;
  /** Every `exocortex.event` payload, in order. */
  events: Record<string, unknown>[];
  /** Every revocation the gateway announced. */
  revocations: Record<string, unknown>[];
  disconnected: () => boolean;
  close: () => void;
}

/** Opens the application socket with a cookie (or without one) and records what arrives. */
export async function openRealtime(cookie: string | null): Promise<RecordedSocket> {
  const socket = io(LAB_ORIGIN, {
    path: '/realtime',
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: cookie === null ? { origin: LAB_ORIGIN } : { cookie, origin: LAB_ORIGIN },
  });
  const events: Record<string, unknown>[] = [];
  const revocations: Record<string, unknown>[] = [];
  let gone = false;
  socket.on(REALTIME_EVENT, (payload: Record<string, unknown>) => events.push(payload));
  socket.on(REVOCATION_EVENT, (payload: Record<string, unknown>) => revocations.push(payload));
  socket.on('disconnect', () => {
    gone = true;
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The realtime socket did not connect')),
      10_000,
    );
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return {
    socket,
    events,
    revocations,
    disconnected: () => gone || !socket.connected,
    close: () => socket.close(),
  };
}

/** `workspace.subscribe`, answered with the gateway's verdict. */
export async function subscribeWorkspace(
  connection: RecordedSocket,
  workspaceId: string,
): Promise<{ ok: boolean; code?: string }> {
  return (await connection.socket
    .timeout(10_000)
    .emitWithAck('workspace.subscribe', { workspaceId })) as { ok: boolean; code?: string };
}

export interface RecordedCollaboration {
  authenticated: () => boolean;
  failures: () => string[];
  /** Close codes in the order they arrived; 4403 is a revocation. */
  closeCodes: () => number[];
  close: () => void;
}

/**
 * Opens a collaboration connection with a ticket from
 * `POST /api/documents/:id/collaboration-ticket`. Reconnecting is left to
 * the provider's defaults, as in the browser: a revoked connection that comes
 * back on its own is exactly what must not happen.
 */
export async function openCollaboration(ticket: {
  ticket: string;
  documentName: string;
  collaborationUrl: string;
}): Promise<RecordedCollaboration> {
  let authenticated = false;
  const failures: string[] = [];
  const closeCodes: number[] = [];
  const url = new URL(ticket.collaborationUrl, LAB_ORIGIN.replace(/^http/, 'ws')).toString();
  const provider = new HocuspocusProvider({
    url,
    name: ticket.documentName,
    token: ticket.ticket,
    document: new Y.Doc(),
    onAuthenticated: () => {
      authenticated = true;
    },
    onAuthenticationFailed: ({ reason }) => {
      failures.push(reason);
    },
    onClose: ({ event }) => {
      closeCodes.push(event.code);
    },
  });
  const deadline = Date.now() + 10_000;
  while (!authenticated && failures.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    authenticated: () => authenticated,
    failures: () => failures,
    closeCodes: () => closeCodes,
    close: () => provider.destroy(),
  };
}

/**
 * Whether the application socket turns a cookie away: refused during the
 * handshake, or connected and then closed by the gateway within five
 * seconds, which is how it answers a session it does not accept.
 */
export async function realtimeRefuses(cookie: string): Promise<boolean> {
  let connection: RecordedSocket;
  try {
    connection = await openRealtime(cookie);
  } catch {
    return true;
  }
  try {
    return await eventually(() => connection.disconnected(), 5_000);
  } finally {
    connection.close();
  }
}
