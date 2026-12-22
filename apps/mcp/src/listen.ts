import {
  forSubscription,
  type JsonRpcId,
  type JsonRpcNotification,
  type ListenChannel,
  resourceUpdatedNotification,
  subscriptionAcknowledged,
} from '@exocortex/mcp-tools';

/**
 * The `subscriptions/listen` streams of revision 2026-07-28 on stdio (issue
 * #444, ADR-150).
 *
 * Over HTTP each is a response of its own. Here they share stdout, so every
 * line says which request it belongs to, and a client may hold several.
 */
export function createListenChannel(options: {
  write: (message: JsonRpcNotification) => void;
  /** Called when a subscription wants to hear about pages: opens the feed. */
  onResources: () => void;
}): ListenChannel & { changed: (uris: readonly string[]) => void } {
  const open = new Map<JsonRpcId, ReadonlySet<string>>();
  return {
    open(id, filter) {
      const uris = filter.resourceSubscriptions ?? [];
      open.set(id, new Set(uris));
      options.write(forSubscription(id, subscriptionAcknowledged(filter)));
      if (uris.length > 0) options.onResources();
    },
    cancel(id) {
      open.delete(id);
    },
    changed(uris) {
      for (const [id, wanted] of open) {
        for (const uri of uris) {
          if (wanted.has(uri)) options.write(forSubscription(id, resourceUpdatedNotification(uri)));
        }
      }
    },
  };
}
