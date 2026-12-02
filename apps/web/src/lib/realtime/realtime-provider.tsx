'use client';

import * as React from 'react';
import { io, type Socket } from 'socket.io-client';

import {
  type ApplicationEvent,
  type ApplicationEventType,
  type GrantsChanged,
  REALTIME_EVENT_NAME,
  REALTIME_GRANTS_CHANGED_EVENT_NAME,
  REALTIME_REVOCATION_EVENT_NAME,
  REALTIME_SOCKET_PATH,
  type SubscriptionResult,
  type SubscriptionRevoked,
} from '@exocortex/contracts';

import { installConnectionDiagnostics } from '../connection-diagnostics';
import { logConnection } from '../connection-log';
import { realtimeOrigin } from '../env';
import { onWakeSignals, type WakeReason } from '../wake-signals';

export type RealtimeStatus = 'connecting' | 'connected' | 'disconnected';

type Listener = (event: ApplicationEvent) => void;
type GrantsListener = (message: GrantsChanged) => void;

interface RealtimeContextValue {
  status: RealtimeStatus;
  /** Subscribes to a workspace room. The server authorizes the subscription. */
  subscribe: (workspaceId: string) => void;
  /**
   * Follows one page's database events without a workspace room, for a page
   * reached through a grant (issue #315). Returns the function that lets go.
   * The server authorizes the subscription and every delivery.
   */
  watchPage: (documentId: string) => () => void;
  /** Registers a listener for one event type. Returns an unsubscribe function. */
  on: <TType extends ApplicationEventType>(
    type: TType,
    listener: (event: Extract<ApplicationEvent, { type: TType }>) => void,
  ) => () => void;
  /**
   * Registers a listener for "a page grant this account holds changed"
   * (issue #232). Returns an unsubscribe function.
   */
  onGrantsChanged: (listener: GrantsListener) => () => void;
  /** Last subscription rejection, if any. Surfaced in the UI. */
  lastError: string | null;
}

const RealtimeContext = React.createContext<RealtimeContextValue | null>(null);

const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;
/** How long a connection must last before it counts as healthy. */
const RECONNECT_STABLE_AFTER_MS = 3_000;

/**
 * Writes down what Socket.IO's own reconnect machinery is doing.
 *
 * The manager retries underneath the socket, and none of that surfaces on the
 * socket itself: from the outside a channel that is patiently retrying and one
 * that has quietly stopped look exactly alike, which is the ambiguity that made
 * an intermittent outage impossible to read. These five events say which of the
 * two it is.
 */
function recordEngine(socket: Socket): void {
  const manager = socket.io;
  manager.on('reconnect_attempt', (attempt: number) =>
    logConnection('app', 'engine.reconnect_attempt', { attempt }),
  );
  manager.on('reconnect', (attempt: number) =>
    logConnection('app', 'engine.reconnect', { attempt }),
  );
  manager.on('reconnect_error', (error: Error) =>
    logConnection('app', 'engine.reconnect_error', { message: error.message }),
  );
  manager.on('reconnect_failed', () => logConnection('app', 'engine.reconnect_failed'));
  manager.on('error', (error: Error) =>
    logConnection('app', 'engine.error', { message: error.message }),
  );
}

/**
 * Application realtime channel.
 *
 * Separate from the Yjs collaboration socket by design (ADR-008): this socket
 * carries domain events (tree changes, job progress, AI streaming) while
 * Hocuspocus carries document updates.
 */
export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = React.useState<RealtimeStatus>('connecting');
  const [lastError, setLastError] = React.useState<string | null>(null);
  const socketRef = React.useRef<Socket | null>(null);
  const listeners = React.useRef(new Map<string, Set<Listener>>());
  const subscribed = React.useRef(new Set<string>());
  const grantsListeners = React.useRef(new Set<GrantsListener>());
  /** Followed pages and how many components follow each (issue #315). */
  const watchedPages = React.useRef(new Map<string, number>());

  React.useEffect(() => {
    installConnectionDiagnostics();
    /** Backoff for manual reconnects, doubling from 1s to a 30s ceiling. */
    let retryDelay = RECONNECT_BASE_DELAY_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stableTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleReconnect = (): void => {
      if (retryTimer !== null) return;
      logConnection('app', 'backoff.scheduled', { delayMs: retryDelay });
      retryTimer = setTimeout(() => {
        retryTimer = null;
        retryDelay = Math.min(retryDelay * 2, RECONNECT_MAX_DELAY_MS);
        logConnection('app', 'backoff.fired', { nextDelayMs: retryDelay });
        socketRef.current?.connect();
      }, retryDelay);
    };

    const socket = io(realtimeOrigin(), {
      path: REALTIME_SOCKET_PATH,
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnectionDelay: 500,
      reconnectionDelayMax: 5_000,
    });
    socketRef.current = socket;
    logConnection('app', 'socket.created', {
      origin: realtimeOrigin(),
      path: REALTIME_SOCKET_PATH,
    });
    recordEngine(socket);

    socket.on('connect', () => {
      logConnection('app', 'socket.connected', {
        id: socket.id ?? null,
        transport: socket.io.engine?.transport?.name ?? null,
      });
      setStatus('connected');
      setLastError(null);
      // The backoff resets only once the connection has *lasted*, never on the
      // `connect` event itself: a socket the gateway is about to reject still
      // fires `connect` first, so resetting here would hold the delay at its
      // minimum forever and turn a signed-out tab into a permanent retry loop
      // against our own gateway.
      if (stableTimer !== null) clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        stableTimer = null;
        if (socket.connected) retryDelay = RECONNECT_BASE_DELAY_MS;
      }, RECONNECT_STABLE_AFTER_MS);
      // Re-subscribe after a reconnect; rooms live on the server.
      for (const workspaceId of subscribed.current) {
        socket.emit('workspace.subscribe', { workspaceId }, (result: SubscriptionResult) => {
          if (!result.ok) setLastError(result.code);
        });
      }
      for (const documentId of watchedPages.current.keys()) {
        socket.emit('page.subscribe', { documentId });
      }
    });
    socket.on('disconnect', (reason) => {
      logConnection('app', 'socket.disconnected', { reason });
      setStatus('disconnected');
      if (stableTimer !== null) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
      // Socket.IO reconnects on its own after a dropped network, but never
      // after the *server* closed the connection -- that is documented
      // behaviour, and `io server disconnect` is exactly what the gateway
      // produces when it rejects a socket that carried no session
      // (`handleConnection` calls `client.disconnect(true)`).
      //
      // The provider mounts with the app shell, so a socket can open in the
      // moment between the page loading and the session cookie existing: a
      // first sign-in on a fresh browser hits that window. Without this, the
      // rejection is permanent, the connection pill stays red for the whole
      // visit, and only a reload fixes it.
      //
      // Backoff rather than a tight retry: if the visitor really is signed out,
      // every attempt is refused, and hammering our own gateway would be the
      // wrong way to find that out.
      if (reason === 'io server disconnect') scheduleReconnect();
    });
    socket.on('connect_error', (error: Error) => {
      logConnection('app', 'socket.connect_error', {
        message: error.message,
        active: socket.io.engine !== undefined,
      });
      setStatus('disconnected');
    });

    socket.on(REALTIME_EVENT_NAME, (event: ApplicationEvent) => {
      const set = listeners.current.get(event.type);
      if (set === undefined) return;
      for (const listener of set) listener(event);
    });

    /**
     * The server dropped one of this socket's subscriptions because the
     * authorization behind it changed (issue #62).
     *
     * Answering with a fresh `workspace.subscribe` is the whole protocol: the
     * server decides again, from the membership as it is now. A role that grew
     * arrives that way rather than by the server quietly widening a room the
     * socket was already in, and a membership that is gone comes back as a
     * refusal -- which is the one case where the workspace is dropped from the
     * resubscribe set, so a later reconnect does not ask for it again.
     */
    socket.on(REALTIME_REVOCATION_EVENT_NAME, (message: SubscriptionRevoked) => {
      logConnection('app', 'subscription.revoked', {
        workspaceId: message.workspaceId,
        reason: message.reason,
      });
      if (!subscribed.current.has(message.workspaceId)) return;
      socket.emit(
        'workspace.subscribe',
        { workspaceId: message.workspaceId },
        (result: SubscriptionResult) => {
          if (result.ok) return;
          subscribed.current.delete(message.workspaceId);
          setLastError(result.code);
        },
      );
    });

    // A grant this account holds was given, changed or withdrawn. Not a
    // subscription matter: a grantee is no member, so the notice arrives
    // whatever this socket is subscribed to (issue #232).
    socket.on(REALTIME_GRANTS_CHANGED_EVENT_NAME, (message: GrantsChanged) => {
      logConnection('app', 'grants.changed', { workspaceId: message.workspaceId });
      for (const listener of grantsListeners.current) listener(message);
      // A followed page the server let go of, or refused, may be readable
      // again under the changed grant; asking again is how to find out.
      for (const documentId of watchedPages.current.keys()) {
        socket.emit('page.subscribe', { documentId });
      }
    });

    /**
     * A tab the user just came back to must not sit out a grown backoff.
     *
     * The delay above doubles towards half a minute, and a deploy that restarts
     * the API refuses several attempts in a row, so by the time the unit is
     * back the tab may be most of a minute away from trying again. That is the
     * exact window in which someone looks at the header, sees "getrennt", and
     * reloads. Returning to the tab or regaining the network is a fresh signal
     * rather than another failure, so it clears the backoff and retries at
     * once. `connect()` on an already open socket is a no-op.
     */
    const reconnectNow = (reason: WakeReason): void => {
      logConnection('app', 'wake', {
        reason,
        connected: socket.connected,
        pendingBackoff: retryTimer !== null,
      });
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      retryDelay = RECONNECT_BASE_DELAY_MS;
      if (!socket.connected) socket.connect();
    };
    const detachWake = onWakeSignals(reconnectNow);

    return () => {
      if (retryTimer !== null) clearTimeout(retryTimer);
      if (stableTimer !== null) clearTimeout(stableTimer);
      detachWake();
      socket.close();
      socketRef.current = null;
    };
  }, []);

  const subscribe = React.useCallback((workspaceId: string) => {
    subscribed.current.add(workspaceId);
    const socket = socketRef.current;
    if (socket === null || !socket.connected) return;
    socket.emit('workspace.subscribe', { workspaceId }, (result: SubscriptionResult) => {
      if (!result.ok) setLastError(result.code);
    });
  }, []);

  const watchPage = React.useCallback((documentId: string): (() => void) => {
    const count = watchedPages.current.get(documentId) ?? 0;
    watchedPages.current.set(documentId, count + 1);
    const socket = socketRef.current;
    // A refusal needs no answer here: a page outside every grant simply
    // stays quiet, and its own read says why.
    if (count === 0 && socket !== null && socket.connected) {
      socket.emit('page.subscribe', { documentId });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (watchedPages.current.get(documentId) ?? 1) - 1;
      if (remaining > 0) {
        watchedPages.current.set(documentId, remaining);
        return;
      }
      watchedPages.current.delete(documentId);
      const current = socketRef.current;
      if (current !== null && current.connected) current.emit('page.unsubscribe', { documentId });
    };
  }, []);

  const on = React.useCallback(
    <TType extends ApplicationEventType>(
      type: TType,
      listener: (event: Extract<ApplicationEvent, { type: TType }>) => void,
    ): (() => void) => {
      const set = listeners.current.get(type) ?? new Set<Listener>();
      const wrapped = listener as Listener;
      set.add(wrapped);
      listeners.current.set(type, set);
      return () => {
        set.delete(wrapped);
      };
    },
    [],
  );

  const onGrantsChanged = React.useCallback((listener: GrantsListener): (() => void) => {
    grantsListeners.current.add(listener);
    return () => {
      grantsListeners.current.delete(listener);
    };
  }, []);

  const value = React.useMemo<RealtimeContextValue>(
    () => ({ status, subscribe, watchPage, on, onGrantsChanged, lastError }),
    [status, subscribe, watchPage, on, onGrantsChanged, lastError],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const context = React.useContext(RealtimeContext);
  if (context === null) {
    throw new Error('useRealtime must be used inside a RealtimeProvider');
  }
  return context;
}

/** Subscribes to one event type for the lifetime of the component. */
export function useRealtimeEvent<TType extends ApplicationEventType>(
  type: TType,
  listener: (event: Extract<ApplicationEvent, { type: TType }>) => void,
): void {
  const { on } = useRealtime();
  const stable = React.useRef(listener);

  // Writing a ref during render is not allowed; the effect keeps the latest
  // callback without re-subscribing on every render.
  React.useEffect(() => {
    stable.current = listener;
  }, [listener]);

  React.useEffect(() => on(type, (event) => stable.current(event)), [on, type]);
}

/** Runs `listener` whenever a page grant this account holds changed (issue #232). */
export function useGrantsChanged(listener: (message: GrantsChanged) => void): void {
  const { onGrantsChanged } = useRealtime();
  const stable = React.useRef(listener);

  React.useEffect(() => {
    stable.current = listener;
  }, [listener]);

  React.useEffect(() => onGrantsChanged((message) => stable.current(message)), [onGrantsChanged]);
}

/**
 * Follows a page's database events while the component is mounted, when the
 * reader reached it through a grant (issue #315). A member hears them through
 * the workspace room already, so `enabled` is false outside the shared view.
 */
export function usePageRealtime(documentId: string | undefined, enabled: boolean): void {
  const { watchPage } = useRealtime();
  React.useEffect(() => {
    if (!enabled || documentId === undefined) return undefined;
    return watchPage(documentId);
  }, [watchPage, documentId, enabled]);
}
