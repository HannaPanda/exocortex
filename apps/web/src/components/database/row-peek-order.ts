/**
 * The order the side panel steps through with "vorige/nächste Zeile" (issue
 * #332): the rows exactly as the view beside it shows them, filtered and
 * sorted, because that is the list the reader is looking at.
 *
 * Every mounted view of a database reports its list under a key of its own;
 * a page can hold several (embedded databases), and the panel steps through
 * the first list that contains the open row. Pure, apart from the store,
 * which is a plain subscription so a view reporting its rows re-renders the
 * panel and not the table.
 */
export type PeekOrders = ReadonlyMap<string, readonly string[]>;

export interface PeekNeighbours {
  previous: string | null;
  next: string | null;
}

const NONE: PeekNeighbours = { previous: null, next: null };

/** The rows before and after `rowId` in the first list that holds it. */
export function neighboursOf(orders: PeekOrders, rowId: string | null): PeekNeighbours {
  if (rowId === null) return NONE;
  for (const ids of orders.values()) {
    const index = ids.indexOf(rowId);
    if (index === -1) continue;
    return {
      previous: index > 0 ? (ids[index - 1] ?? null) : null,
      next: ids[index + 1] ?? null,
    };
  }
  return NONE;
}

/** Each id once, at its first place: a calendar shows a long entry on every day. */
export function uniqueInOrder(ids: Iterable<string>): string[] {
  return [...new Set(ids)];
}

export interface PeekOrderStore {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => PeekOrders;
  report: (key: string, ids: readonly string[]) => void;
  remove: (key: string) => void;
}

function sameList(left: readonly string[] | undefined, right: readonly string[]): boolean {
  if (left === undefined || left.length !== right.length) return false;
  return left.every((id, index) => id === right[index]);
}

export function createPeekOrderStore(): PeekOrderStore {
  let orders: PeekOrders = new Map();
  const listeners = new Set<() => void>();
  const publish = (next: PeekOrders): void => {
    orders = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => orders,
    report(key, ids) {
      if (sameList(orders.get(key), ids)) return;
      const next = new Map(orders);
      next.set(key, ids);
      publish(next);
    },
    remove(key) {
      if (!orders.has(key)) return;
      const next = new Map(orders);
      next.delete(key);
      publish(next);
    },
  };
}
