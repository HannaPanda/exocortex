'use client';

import * as React from 'react';

/**
 * Storage-backed state (see `PersistentStateScope`) without a hydration mismatch and without calling
 * `setState` from an effect.
 *
 * `useSyncExternalStore` is exactly the right tool here: the server snapshot is
 * the fallback value, the client snapshot is the stored value, and React performs
 * the switch during hydration itself.
 */
interface Store {
  subscribe: (onStoreChange: () => void) => () => void;
  getSnapshot: () => string | null;
  set: (raw: string) => void;
}

/**
 * Where a value lives.
 *
 * - `browser` (the default): one value for the whole browser. A change in one
 *   tab reaches every other open tab through the `storage` event.
 * - `tab`: each tab keeps its own value in `sessionStorage`, so what one tab
 *   changes never moves another (issue #361, the shape of issue #231). The
 *   last choice is still written to `localStorage`, but only as the starting
 *   value of a tab that has none yet, and no `storage` listener is attached:
 *   that listener is exactly what switched every tab at once.
 */
export type PersistentStateScope = 'browser' | 'tab';

const stores = new Map<string, Store>();

// A private window, blocked site data or a full quota make the storage throw.
// What is kept here is a convenience, so the value then lives for the tab only.
function readStorage(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(storage: () => Storage, key: string, raw: string): void {
  try {
    storage().setItem(key, raw);
  } catch {
    // Kept in memory by the store; nothing else to do.
  }
}

const local = (): Storage => window.localStorage;
const session = (): Storage => window.sessionStorage;

/**
 * Marks a tab that started with nothing stored, so it keeps the fallback. An
 * empty string is never a stored value: every value is written as JSON.
 */
const STARTED_EMPTY = '';

/**
 * A tab's own value first. A tab without one starts from the browser's last
 * choice and keeps it as its own, so a reload later does not pick up what
 * another tab chose in the meantime; a tab that found no choice at all keeps
 * that too, and stays on the fallback.
 */
export function readTabScoped(key: string): string | null {
  const own = readStorage(session, key);
  if (own !== null) return own === STARTED_EMPTY ? null : own;
  const start = readStorage(local, key);
  writeStorage(session, key, start ?? STARTED_EMPTY);
  return start;
}

export function writeTabScoped(key: string, raw: string): void {
  writeStorage(session, key, raw);
  writeStorage(local, key, raw);
}

function storeFor(key: string, scope: PersistentStateScope): Store {
  const id = `${scope}:${key}`;
  const existing = stores.get(id);
  if (existing !== undefined) return existing;

  const listeners = new Set<() => void>();
  // The snapshot must be referentially stable between changes, otherwise React
  // re-renders forever.
  let cached: string | null = null;
  let initialized = false;

  const store: Store = {
    subscribe: (onStoreChange) => {
      listeners.add(onStoreChange);
      if (scope === 'tab') {
        // Within the tab every user of the key shares this store; other tabs
        // are deliberately not listened to.
        return () => listeners.delete(onStoreChange);
      }
      const onStorage = (event: StorageEvent): void => {
        if (event.key !== key) return;
        cached = event.newValue;
        for (const listener of listeners) listener();
      };
      window.addEventListener('storage', onStorage);
      return () => {
        listeners.delete(onStoreChange);
        window.removeEventListener('storage', onStorage);
      };
    },
    getSnapshot: () => {
      if (!initialized) {
        cached = scope === 'tab' ? readTabScoped(key) : readStorage(local, key);
        initialized = true;
      }
      return cached;
    },
    set: (raw) => {
      cached = raw;
      initialized = true;
      if (scope === 'tab') writeTabScoped(key, raw);
      else writeStorage(local, key, raw);
      for (const listener of listeners) listener();
    },
  };

  stores.set(id, store);
  return store;
}

export function usePersistentState<TValue>(
  key: string,
  fallback: TValue,
  parse: (raw: string) => TValue,
  scope: PersistentStateScope = 'browser',
): [TValue, (value: TValue) => void] {
  const store = React.useMemo(() => storeFor(key, scope), [key, scope]);
  const raw = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    // Server snapshot: nothing is stored, so the fallback applies.
    () => null,
  );

  const value = React.useMemo(() => {
    if (raw === null) return fallback;
    try {
      return parse(raw);
    } catch {
      // A corrupt entry must not break the layout.
      return fallback;
    }
  }, [fallback, parse, raw]);

  const set = React.useCallback(
    (next: TValue) => {
      store.set(JSON.stringify(next));
    },
    [store],
  );

  return [value, set];
}

/**
 * Browser online/offline state, again through `useSyncExternalStore` so no effect
 * has to push it into React state.
 */
const onlineStore = {
  subscribe: (onStoreChange: () => void) => {
    window.addEventListener('online', onStoreChange);
    window.addEventListener('offline', onStoreChange);
    return () => {
      window.removeEventListener('online', onStoreChange);
      window.removeEventListener('offline', onStoreChange);
    };
  },
  getSnapshot: () => navigator.onLine,
  getServerSnapshot: () => true,
};

export function useIsOffline(): boolean {
  return !React.useSyncExternalStore(
    onlineStore.subscribe,
    onlineStore.getSnapshot,
    onlineStore.getServerSnapshot,
  );
}
