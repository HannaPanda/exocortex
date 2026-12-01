'use client';

import * as React from 'react';

import { useIsOffline } from '@/lib/use-persistent-state';

import { type PresenceDevice } from './presence-device';

/**
 * Shared state between the editor and the application shell.
 *
 * The editor owns the Yjs provider, but the header shows presence, the
 * collaboration connection status and the offline indicator. Instead of lifting
 * the provider into the shell (which would recreate it on every navigation), the
 * editor publishes a small snapshot here.
 */
export interface PresenceUser {
  clientId: number;
  name: string;
  color: string;
  /** `true` for the local user. */
  self: boolean;
  /**
   * `true` for another connection of the same account: the person reading,
   * on a second device or in a second browser (issue #297).
   */
  ownOther: boolean;
  /** "Desktop" or "Mobil", `null` when that connection does not share it. */
  device: PresenceDevice | null;
}

export type CollaborationStatus = 'connecting' | 'connected' | 'disconnected' | 'read-only';

/**
 * Whether the user's own edits have reached the collaboration server.
 * `saving` covers a burst of typing; `saved` is the moment it settled.
 */
export type SaveState = 'idle' | 'saving' | 'saved';

export interface DocumentSessionState {
  documentId: string | null;
  documentTitle: string | null;
  presence: PresenceUser[];
  collaboration: CollaborationStatus;
  /** `true` when the browser reports no network connection. */
  offline: boolean;
  /** `true` when local edits are waiting to be synchronized. */
  pendingSync: boolean;
  saveState: SaveState;
  /** Epoch milliseconds of the last settled edit; `null` before the first one. */
  savedAt: number | null;
  /**
   * The view a database page currently shows, together with the page it belongs
   * to. `null` for an ordinary page.
   *
   * The AI panel needs it: a collection's rows only mean something through a
   * view's filters and sorts, so telling the model about the page without the
   * view would describe a different table than the one on screen. The
   * `documentId` travels along so a stale value from a previous page is
   * recognisable as stale rather than silently applied to the current one.
   */
  activeDatabaseView: { documentId: string; viewId: string } | null;
}

const INITIAL_STATE: DocumentSessionState = {
  documentId: null,
  documentTitle: null,
  presence: [],
  collaboration: 'connecting',
  offline: false,
  pendingSync: false,
  saveState: 'idle',
  savedAt: null,
  activeDatabaseView: null,
};

interface DocumentSessionContextValue {
  state: DocumentSessionState;
  update: (patch: Partial<DocumentSessionState>) => void;
}

const DocumentSessionContext = React.createContext<DocumentSessionContextValue | null>(null);

export function DocumentSessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<DocumentSessionState>(INITIAL_STATE);
  // Read from the browser rather than mirroring it into React state.
  const offline = useIsOffline();

  const update = React.useCallback((patch: Partial<DocumentSessionState>) => {
    setState((current) => ({ ...current, ...patch }));
  }, []);

  const value = React.useMemo(
    () => ({ state: { ...state, offline }, update }),
    [offline, state, update],
  );
  return (
    <DocumentSessionContext.Provider value={value}>{children}</DocumentSessionContext.Provider>
  );
}

export function useDocumentSession(): DocumentSessionContextValue {
  const context = React.useContext(DocumentSessionContext);
  if (context === null) {
    throw new Error('useDocumentSession must be used inside a DocumentSessionProvider');
  }
  return context;
}

/**
 * The colour you wear on your own screen, wherever you appear to yourself: the
 * avatar in the header, your row in a presence list.
 *
 * `presence-1` is the brand amber, and DESIGN.md gives it to the signed-in user
 * on purpose. The question a presence strip answers first is "which one is me",
 * and answering it with a colour that changed per account meant it could not be
 * learned. Amber is the colour this product already uses for "you, now".
 *
 * It is not broadcast. Everyone sees themselves in amber and sees everyone else
 * in the colour that person hashed to, which is why `presenceColor` below never
 * returns this one.
 */
export const SELF_PRESENCE_COLOR = 'var(--presence-1)';

/**
 * Deterministic presence colour so another person keeps the same colour
 * everywhere: the same seed gives the same token in the editor caret, the
 * header avatar and the tooltip.
 *
 * Five tokens, not six. `presence-1` is spent on the local user, so a remote
 * user never draws it and "amber means me" stays true even in a full room.
 */
export const PRESENCE_COLORS = [
  'var(--presence-2)',
  'var(--presence-3)',
  'var(--presence-4)',
  'var(--presence-5)',
  'var(--presence-6)',
] as const;

export function presenceColor(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 100_000;
  }
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length] as string;
}

export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}
