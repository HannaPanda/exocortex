'use client';

import { HocuspocusProvider } from '@hocuspocus/provider';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';

import { COLLABORATION_FOREIGN_HISTORY_REASON } from '@exocortex/contracts';

import {
  type DocumentSessionState,
  presenceColor,
  type PresenceUser,
  SELF_PRESENCE_COLOR,
  useDocumentSession,
} from '@/components/shell/document-session';
import {
  detectPresenceDevice,
  isPresenceDevice,
  PRESENCE_ACCOUNT_FIELD,
  PRESENCE_DEVICE_FIELD,
} from '@/components/shell/presence-device';
import { fetchCollaborationTicket } from '@/lib/api/document-queries';
import { usePresenceDevicePreference } from '@/lib/api/preferences-queries';
import { type ConnectionDetailValue, logConnection } from '@/lib/connection-log';
import { onWakeSignals, type WakeReason } from '@/lib/wake-signals';

import { retireProvider } from './retire-provider';
import { reviveRebuilds, reviveTimer } from './revive-timer';

/**
 * How long a burst of typing has to be quiet before it counts as settled.
 * Yjs sends every update immediately; this only debounces the *display* of that
 * fact, so the indicator does not strobe while the user is writing.
 */
const SETTLE_DELAY_MS = 700;

/**
 * Writes one collaboration event to the shared connection log.
 *
 * At module scope rather than inside the effect so that adding a line costs the
 * effect one call and not one closure, and so the channel name is written down
 * exactly once.
 */
const record = (event: string, detail?: Record<string, ConnectionDetailValue>): void =>
  logConnection('collab', event, detail);

/**
 * How many providers currently exist in this tab.
 *
 * One page can only ever need one. A count that climbs is the signature of a
 * connection that is being rebuilt faster than it is being torn down, and every
 * surviving provider holds a socket the browser counts against its per-host
 * limit -- so a number above one here is the fault, not a symptom of it. Logged
 * on both sides of the lifecycle so a dump shows the climb.
 */
let providerCount = 0;

/**
 * The `token` callback Hocuspocus calls on every socket open.
 *
 * A ticket lives about a minute (`COLLABORATION_TICKET_TTL_SECONDS`), and the
 * provider reconnects on its own for as long as the page is open. Handing over
 * the ticket as a *string* meant every reconnect replayed the one minted at
 * mount: once a single outage outlasted the TTL -- a waking laptop, a wifi blip,
 * a deploy restarting the collaboration unit -- every attempt from then on was
 * rejected as `expired`, every 32 seconds, for ever, and only F5 recovered.
 * Asking again per open means each attempt carries a ticket that is valid.
 *
 * The first call reuses `first` rather than asking for a second ticket for the
 * very same connection.
 */
function ticketSource(documentId: string, first: string): () => Promise<string> {
  let pending: string | null = first;
  return async () => {
    const reusable = pending;
    pending = null;
    if (reusable !== null) {
      record('token.reused');
      return reusable;
    }
    // A rejection here never surfaces anywhere: Hocuspocus awaits this function
    // before it opens the socket, so a failure means no socket and no event --
    // exactly the silence the connection log exists to break.
    record('token.request');
    try {
      const fresh = await fetchCollaborationTicket(documentId);
      record('token.granted');
      return fresh.ticket;
    } catch (cause) {
      record('token.failed', { message: cause instanceof Error ? cause.message : String(cause) });
      throw cause;
    }
  };
}

/** How the shell is told about a change; the provider's `update`, narrowed. */
type PublishSession = (patch: Partial<DocumentSessionState>) => void;

/**
 * Mirrors the awareness states into the shell's presence list.
 *
 * At module scope because presence has nothing to do with the connection's
 * lifecycle: it needs the provider and the current user and nothing else, and
 * it dies with the provider rather than with a timer of its own.
 */
function attachPresence(
  provider: HocuspocusProvider,
  currentUser: { id: string; name: string },
  publish: PublishSession,
  /** What to call a peer whose awareness state carries no name. */
  unknownName: () => string,
): void {
  provider.awareness?.setLocalStateField('user', {
    name: currentUser.name,
    color: presenceColor(currentUser.id),
  });
  // A field of its own rather than inside `user`: the caret extension sets
  // `user` again with the keys it was configured with and drops any other. The account
  // id is what lets a second device of the same person read as "you"
  // (issue #297); the people on the page already see who is there.
  provider.awareness?.setLocalStateField(PRESENCE_ACCOUNT_FIELD, currentUser.id);

  const readPresence = (): void => {
    const states = provider.awareness?.getStates();
    if (states === undefined) return;
    const users: PresenceUser[] = [];
    for (const [clientId, state] of states) {
      const peer = state as Record<string, unknown> & {
        user?: { name?: string; color?: string };
      };
      const user = peer.user;
      if (user === undefined) continue;
      const self = clientId === provider.awareness?.clientID;
      const ownOther = !self && peer[PRESENCE_ACCOUNT_FIELD] === currentUser.id;
      const device = peer[PRESENCE_DEVICE_FIELD];
      users.push({
        clientId,
        name: user.name ?? unknownName(),
        // Your own entry is recoloured on the way in rather than on the way
        // out. The colour in awareness is what everyone else has to see you as,
        // so it stays the hashed one; amber is a local reading of the same
        // state, and it is applied here so there is exactly one place that
        // decides it (see SELF_PRESENCE_COLOR). A second device of your own
        // is you as well, so it is amber too; its device type tells it apart.
        color:
          self || ownOther ? SELF_PRESENCE_COLOR : (user.color ?? presenceColor(String(clientId))),
        self,
        ownOther,
        // Only the two known words are taken from a peer, never whatever
        // else a client might put there.
        device: isPresenceDevice(device) ? device : null,
      });
    }
    publish({ presence: users });
  };

  provider.awareness?.on('change', readPresence);
  readPresence();
}

/**
 * Tells the others on the page which kind of device this is (issue #297),
 * while the account's preference allows it and only once it is known: until
 * the preferences have loaded nothing is sent, so somebody who switched it
 * off never shares the type for the first second of a page either.
 */
function usePresenceDeviceShare(connection: Connection | null): void {
  const preference = usePresenceDevicePreference();
  const share = preference.loaded && preference.enabled;
  React.useEffect(() => {
    const awareness = connection?.provider.awareness;
    if (awareness === undefined || awareness === null) return;
    awareness.setLocalStateField(PRESENCE_DEVICE_FIELD, share ? detectPresenceDevice() : null);
  }, [connection, share]);
}

/**
 * Drives the offline flag and the save indicator from local edits.
 *
 * The shell is told twice per typing burst (once when it starts, once when it
 * settles) rather than on every keystroke, which would re-render the whole
 * application shell while the user types. Returns the timer's canceller.
 */
function attachSaveIndicator(
  ydoc: Y.Doc,
  provider: HocuspocusProvider,
  live: () => boolean,
  publish: PublishSession,
): () => void {
  let settle: ReturnType<typeof setTimeout> | undefined;
  let settling = false;
  ydoc.on('update', (_update: Uint8Array, origin: unknown) => {
    if (origin === provider) return;
    if (!live()) {
      publish({ pendingSync: true });
      return;
    }
    if (!settling) {
      settling = true;
      publish({ saveState: 'saving' });
    }
    clearTimeout(settle);
    settle = setTimeout(() => {
      settling = false;
      publish({ saveState: 'saved', savedAt: Date.now() });
    }, SETTLE_DELAY_MS);
  });
  return () => clearTimeout(settle);
}

/**
 * What to do when the server refuses this tab's copy of the page.
 *
 * The refusal means the copy shares no history with the stored page (ADR-085):
 * merged, the page would carry its content twice. The offline store is what
 * brought it, so it is deleted before the connection is built again from an
 * empty document. Unsynced offline edits in that copy go with it; they belong
 * to a version of the page the server no longer has. Runs once per connection.
 */
function offlineCopyDiscarder(
  persistence: IndexeddbPersistence,
  disposed: () => boolean,
  rebuild: () => void,
): () => void {
  let discarding = false;
  return () => {
    if (discarding || disposed()) return;
    discarding = true;
    record('offline.discard', { reason: 'foreign_history' });
    void persistence.clearData().finally(() => {
      if (!disposed()) rebuild();
    });
  };
}

/** The socket's state as the hook tracks it; see `live` in the effect. */
interface SocketState {
  socket: 'connected' | 'connecting' | 'disconnected';
  authenticated: boolean;
}

/** The provider's status, narrowed to the three states the hook tells apart. */
function socketStatusOf(status: string): SocketState['socket'] {
  return status === 'connected'
    ? 'connected'
    : status === 'connecting'
      ? 'connecting'
      : 'disconnected';
}

/**
 * Revives a connection without replacing it (issue #285).
 *
 * A revival used to be the full rebuild: a fresh ticket, a fresh `Y.Doc`, a
 * fresh provider -- and therefore a fresh editor. The editor unmounted for the
 * spinner, the page collapsed to its title, and the new editor came up at the
 * top of the page. That was the jump a reader saw after unlocking the phone
 * (the socket died while it slept, and showing the tab revived it) and after
 * every outage long enough for the watchdog.
 *
 * Nothing a revival is for needs a new document: the ticket is asked for again
 * on every socket open (`ticketSource`), and `provider.connect()` restarts the
 * socket's retry loop, which is what a refused handshake had ended. So the
 * document, its offline copy and the editor on it stay, and only the socket is
 * opened again. `reviveRebuilds` names the one state that still takes the full
 * rebuild.
 */
function connectionReviver(
  provider: HocuspocusProvider,
  state: () => SocketState,
  rebuild: () => void,
): () => void {
  return () => {
    const { socket, authenticated } = state();
    if (reviveRebuilds(socket, authenticated)) {
      record('revive.rebuild', { socket, authenticated });
      rebuild();
      return;
    }
    record('revive.reconnect', { socket });
    void provider.connect();
  };
}

/** The three objects one open document is made of. */
export interface Connection {
  provider: HocuspocusProvider;
  ydoc: Y.Doc;
  persistence: IndexeddbPersistence;
}

export interface CollaborationConnectionOptions {
  documentId: string;
  /** A label only; a rename must never tear the connection down. */
  documentTitle: string;
  currentUser: { id: string; name: string };
}

export interface CollaborationConnectionState {
  /** `null` until the provider exists; the editor is built from it. */
  connection: Connection | null;
  /** Message for the error state in the reader's language, or `null`. */
  error: string | null;
  /** `true` once the first server handshake has completed. */
  synced: boolean;
  /**
   * Whether the Yjs document is loaded far enough to build an editor on it.
   *
   * An editor must never be mounted over a document that is still empty only
   * because nothing has arrived yet. Tiptap pushes its own initial document
   * into an empty Yjs fragment, and that push is an ordinary concurrent insert:
   * when the stored state lands a moment later, Yjs merges the two instead of
   * replacing one with the other, and the page keeps an empty paragraph that
   * nobody typed. One per visit, for ever -- the leading and trailing blank
   * lines that grew on every page that is read more often than it is written.
   *
   * True once the server has answered, or as soon as the offline copy carries
   * content: both mean the fragment is no longer empty by accident.
   */
  ready: boolean;
  /** Builds the connection again from the ticket up. */
  retry: () => void;
}

/**
 * The two strings the connection needs, in the reader's language.
 *
 * `unknownUser` is a stable getter rather than a string: presence is attached
 * once per connection, and a new name must not mean a new connection.
 */
function useConnectionText(): { startFailed: string; unknownUser: () => string } {
  const t = useTranslations('editor.connection');
  const unknownUser = t('unknownUser');
  const unknownUserRef = React.useRef(unknownUser);
  React.useEffect(() => {
    unknownUserRef.current = unknownUser;
  }, [unknownUser]);
  const readUnknownUser = React.useCallback(() => unknownUserRef.current, []);
  return { startFailed: t('startFailed'), unknownUser: readUnknownUser };
}

/**
 * Owns the live document: the ticket, the Yjs document, its offline copy, the
 * Hocuspocus provider, presence, and everything the application shell is told
 * about all of that.
 *
 * Split out of `collaborative-editor.tsx` so the editor component is about the
 * editor. Nothing here renders; the component decides what a missing connection
 * or an error looks like.
 */
export function useCollaborationConnection({
  documentId,
  documentTitle,
  currentUser,
}: CollaborationConnectionOptions): CollaborationConnectionState {
  const { update } = useDocumentSession();
  // Unpacked so the effect depends on the two values rather than on the object:
  // callers rebuild `currentUser` on every render, and depending on the object
  // would tear the live connection down and back up on each one.
  const { id: userId, name: userName } = currentUser;
  const [connection, setConnection] = React.useState<Connection | null>(null);
  const { startFailed, unknownUser } = useConnectionText();
  // A flag rather than the sentence: the text is looked up while rendering, so
  // it follows the reader's language (and the effect below needs no translator).
  const [failed, setFailed] = React.useState(false);
  const [synced, setSynced] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  /**
   * Bumped by the error state's retry button. The first ticket request is the
   * one thing here with no retry of its own — the provider retries the socket
   * for ever, but a failed `fetchCollaborationTicket` used to end the attempt
   * and leave a dead panel behind until the whole page was reloaded.
   */
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt((previous) => previous + 1), []);
  /**
   * Consecutive revivals, for the backoff below. A ref rather than state: a
   * revival re-runs the effect, so the count has to survive that, and it must
   * never cause a render of its own.
   */
  const reviveCount = React.useRef(0);
  /** The document the backoff above belongs to; see the effect. */
  const reviveDocument = React.useRef(documentId);

  /**
   * The title is a label, not part of the connection.
   *
   * It used to be a dependency of the effect below, which meant that renaming a
   * page tore the live connection down and built a new one: a fresh ticket, a
   * fresh `Y.Doc`, a fresh IndexedDB handle, and in between a spinner where the
   * editor had been. Anything typed in that gap went into a document that was
   * about to be thrown away. Reading it through a ref keeps the current value
   * available to `connect()` without making a rename a reconnect.
   */
  const documentTitleRef = React.useRef(documentTitle);

  // The session label follows the title on its own, with nothing torn down.
  // Declared before the connection effect so that on the first mount the ref is
  // already current by the time `connect()` reads it.
  React.useEffect(() => {
    documentTitleRef.current = documentTitle;
    update({ documentTitle });
  }, [documentTitle, update]);

  // Connection setup. Re-runs only when the document or the user changes.
  React.useEffect(() => {
    // Opening a different document is not a failed attempt at this one, so it
    // starts over with the short delay rather than inheriting a grown backoff.
    if (reviveDocument.current !== documentId) {
      reviveDocument.current = documentId;
      reviveCount.current = 0;
    }

    let disposed = false;
    let active: Connection | null = null;
    // Cancels the save indicator's debounce; set once `connect()` has run.
    let stopSaveIndicator: (() => void) | undefined;
    // Watchdog for a connection that never came back; cleared on unmount.
    // No `disposed` check in the rebuild: the cleanup cancels the timer, and
    // `now()` is only reached from a handler that checks it first. Without a
    // provider a revival is the rebuild; with one, `connectionReviver`.
    let reviveAction: () => void = retry;
    const revive = reviveTimer(reviveCount, () => reviveAction(), record);

    /**
     * What a wake signal should do, once there is a connection to do it to.
     *
     * The listeners are attached here, in the effect body, and not inside
     * `connect()` where the handler is written. That distinction was a real
     * defect for a few hours on 2026-09-08: `connect()` is async, so a `retry()`
     * arriving while it was still awaiting its ticket ran this cleanup *first*,
     * found nothing attached yet, and `connect()` then attached listeners that
     * nothing would ever remove. Each orphan called `retry()` on the next tab
     * switch, which mounted another effect, which left another orphan. Providers
     * doubled with every visit to the tab until the browser refused to open any
     * further socket -- a refusal that never reaches the server, which is why
     * nginx saw nothing at all while the tab was dead.
     *
     * Attaching them to the effect's own lifetime makes that impossible: the
     * cleanup below always detaches exactly what the effect attached, however
     * far `connect()` got.
     */
    let onWake: ((reason: WakeReason) => void) | null = null;
    const detachWake = onWakeSignals((reason) => onWake?.(reason));

    const connect = async (): Promise<void> => {
      setFailed(false);
      setSynced(false);
      setReady(false);
      update({
        documentId,
        documentTitle: documentTitleRef.current,
        collaboration: 'connecting',
        presence: [],
        saveState: 'idle',
        savedAt: null,
      });

      let ticket: Awaited<ReturnType<typeof fetchCollaborationTicket>>;
      record('ticket.request', { documentId, attempt });
      try {
        ticket = await fetchCollaborationTicket(documentId);
      } catch (cause) {
        record('ticket.failed', {
          message: cause instanceof Error ? cause.message : String(cause),
        });
        if (disposed) return;
        setFailed(true);
        // Nothing below has run, so neither the watchdog nor the wake handler
        // is armed, and the retry button was the only way back. When the
        // watchdog itself rebuilt the connection during an API outage, that
        // left the tab without a socket and without a further attempt for as
        // long as it stayed open (issue #166). The failed ticket is one more
        // failure for the same backoff, and a returning reader still retries
        // at once.
        revive.schedule({ reason: 'ticket' });
        onWake = (reason: WakeReason): void => {
          record('wake', { reason, ticket: false, disposed });
          if (!disposed) revive.now();
        };
        return;
      }
      record('ticket.granted', {
        url: ticket.collaborationUrl,
        name: ticket.documentName,
        access: ticket.access,
      });
      if (disposed) {
        record('ticket.discarded', { reason: 'disposed' });
        return;
      }

      const ydoc = new Y.Doc();
      // Offline persistence: the local copy is available before the socket opens.
      const persistence = new IndexeddbPersistence(`exocortex:${documentId}`, ydoc);

      /**
       * Releases the editor onto this document; see `ready` on the state.
       *
       * The offline copy counts as an answer as long as it carries something:
       * a page that was read before opens without the network, and a fragment
       * that already has content cannot be mistaken for an empty document.
       * An empty local copy says nothing, so it waits for the server.
       */
      const markReady = (): void => {
        if (!disposed) setReady(true);
      };
      void persistence.whenSynced.then(() => {
        // A state vector of one byte is the encoding of "no client has written
        // anything here", which is the one case an editor must not be built on.
        if (Y.encodeStateVector(ydoc).length > 1) markReady();
      });

      const discardOfflineCopy = offlineCopyDiscarder(persistence, () => disposed, retry);
      const nextTicket = ticketSource(documentId, ticket.ticket);

      /**
       * An open socket is not a usable document. The two used to be reported as
       * one, so a connection whose ticket was refused showed "Verbunden" in the
       * header while nothing was being synchronized at all. Both halves are
       * tracked, and only both together count as live — which is also what
       * decides whether a local edit is still pending.
       */
      let socketStatus: SocketState['socket'] = 'connecting';
      let authenticated = false;
      const live = (): boolean => socketStatus === 'connected' && authenticated;
      /**
       * Rebuilds the connection once it has been unusable for too long.
       *
       * Armed on every status change: a live connection disarms it and clears
       * the backoff, anything else gives the provider a window to recover on
       * its own before the connection is thrown away and built again.
       */
      const armRevive = (): void => {
        revive.cancel();
        if (live()) {
          reviveCount.current = 0;
          return;
        }
        revive.schedule({ socket: socketStatus, authenticated });
      };

      const publishStatus = (): void => {
        update({
          collaboration: live()
            ? ticket.access === 'read'
              ? 'read-only'
              : 'connected'
            : socketStatus === 'disconnected'
              ? 'disconnected'
              : 'connecting',
        });
        armRevive();
      };

      providerCount += 1;
      record('provider.create', {
        url: ticket.collaborationUrl,
        name: ticket.documentName,
        live: providerCount,
      });
      const provider = new HocuspocusProvider({
        url: ticket.collaborationUrl,
        name: ticket.documentName,
        document: ydoc,
        token: nextTicket,
        onOpen: () => record('socket.open'),
        onClose: ({ event }) => {
          record('socket.close', { code: event.code, reason: event.reason });
          if (event.reason === COLLABORATION_FOREIGN_HISTORY_REASON) discardOfflineCopy();
        },
        onStatus: ({ status }) => {
          record('status', { status });
          socketStatus = socketStatusOf(status);
          // Every new socket re-authenticates; until it has, the document is not
          // usable even though the socket may already be open.
          if (socketStatus !== 'connected') authenticated = false;
          publishStatus();
        },
        onAuthenticated: () => {
          record('authenticated');
          authenticated = true;
          publishStatus();
        },
        onAuthenticationFailed: () => {
          record('authentication.failed');
          authenticated = false;
          publishStatus();
        },
        onSynced: () => {
          record('synced');
          setSynced(true);
          markReady();
          update({ pendingSync: false });
        },
        onDisconnect: () => {
          record('disconnected');
          socketStatus = 'disconnected';
          authenticated = false;
          publishStatus();
        },
      });

      const socketState = (): SocketState => ({ socket: socketStatus, authenticated });
      reviveAction = connectionReviver(provider, socketState, retry);
      stopSaveIndicator = attachSaveIndicator(ydoc, provider, live, update);
      attachPresence(provider, { id: userId, name: userName }, update, unknownUser);

      // A provider that never emits a status change would otherwise never arm
      // the watchdog at all.
      armRevive();

      /**
       * Coming back to the tab is a fresh signal, not another failure: the
       * backoff above suits a page nobody is looking at, not someone who
       * returns to "getrennt" in the header. A connection that is merely
       * `connecting` is left alone, because restarting an attempt still in
       * flight would replace one wait with another.
       */
      onWake = (reason: WakeReason): void => {
        record('wake', { reason, socket: socketStatus, authenticated, disposed });
        if (disposed || live() || socketStatus === 'connecting') return;
        revive.now();
      };

      active = { provider, ydoc, persistence };
      if (disposed) {
        providerCount -= 1;
        record('provider.discarded', { reason: 'disposed', live: providerCount });
        retireProvider(provider);
        void persistence.destroy();
        ydoc.destroy();
        return;
      }
      setConnection(active);
    };

    void connect();

    return () => {
      disposed = true;
      record('teardown');
      onWake = null;
      stopSaveIndicator?.();
      revive.cancel();
      detachWake();
      if (active !== null) {
        providerCount -= 1;
        record('provider.destroy', { live: providerCount });
        retireProvider(active.provider);
        void active.persistence.destroy();
        active.ydoc.destroy();
      }
      setConnection(null);
      update({
        documentId: null,
        presence: [],
        collaboration: 'connecting',
        saveState: 'idle',
        savedAt: null,
      });
    };
    // `update` and `unknownUser` are stable (useCallback). `documentTitle` is
    // deliberately absent; see the ref above for why. `attempt` is here so the
    // retry button rebuilds the connection from the ticket up.
  }, [attempt, documentId, retry, unknownUser, update, userId, userName]);

  const error = failed ? startFailed : null;
  usePresenceDeviceShare(connection);

  return { connection, error, synced, ready, retry };
}
