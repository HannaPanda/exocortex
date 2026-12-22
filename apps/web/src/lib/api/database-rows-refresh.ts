import { type QueryClient } from '@tanstack/react-query';

/**
 * How much time each request of a refresh has to itself, in milliseconds.
 *
 * The API answers 300 requests a minute on one route. A view of many rows is
 * read again in several requests, and a change to several rows arrives as one
 * event per row, so a refresh per event would run into that limit by itself
 * (issue #447). At this pace one database costs at most 120 a minute, whatever
 * happens to it, which leaves room for a second tab.
 */
export const ROWS_REFRESH_MS_PER_REQUEST = 500;

interface RefreshState {
  /** When the next refresh may start. */
  notBefore: number;
  running: Promise<void> | null;
  /** The refresh that is waiting, which every further change joins. */
  waiting: Promise<void> | null;
}

const states = new WeakMap<QueryClient, Map<string, RefreshState>>();

/** How many requests the rows on screen take to read again. */
function requestCount(client: QueryClient, documentId: string): number {
  return client
    .getQueryCache()
    .findAll({ queryKey: ['database', documentId, 'rows'], type: 'active' })
    .reduce((sum, query) => {
      const data: unknown = query.state.data;
      const pages =
        typeof data === 'object' && data !== null && 'pages' in data ? data.pages : undefined;
      return sum + (Array.isArray(pages) ? pages.length : 1);
    }, 0);
}

/**
 * Reads the rows of a database again after something changed in it: at once
 * when nothing was read just before, and otherwise together with everything
 * else that changes until the next refresh is due.
 *
 * The promise is done when a refresh that started after this call is, so
 * whoever waits for it sees their own change. An open row and its header hold
 * the same values, and a rollup in it may read another database, so they are
 * part of every refresh.
 */
export function refreshDatabaseRows(client: QueryClient, documentId: string): Promise<void> {
  let byDatabase = states.get(client);
  if (byDatabase === undefined) {
    byDatabase = new Map();
    states.set(client, byDatabase);
  }
  let state = byDatabase.get(documentId);
  if (state === undefined) {
    state = { notBefore: 0, running: null, waiting: null };
    byDatabase.set(documentId, state);
  }
  const current = state;
  current.waiting ??= whenDue(current).then(() => {
    current.waiting = null;
    const requests = Math.max(1, requestCount(client, documentId));
    current.notBefore = Date.now() + requests * ROWS_REFRESH_MS_PER_REQUEST;
    const running = Promise.all([
      client.invalidateQueries({ queryKey: ['database', documentId, 'rows'] }),
      client.invalidateQueries({ queryKey: ['database', 'row'] }),
    ]).then(() => undefined);
    current.running = running;
    return running;
  });
  return current.waiting;
}

/** Waits for the refresh under way and for the pace, in that order. */
async function whenDue(state: RefreshState): Promise<void> {
  await state.running;
  const wait = state.notBefore - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}
