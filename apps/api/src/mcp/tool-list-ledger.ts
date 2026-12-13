import { type Logger } from '@exocortex/logger';
import { closeConnection, createRedisConnection, type Redis } from '@exocortex/queue';

/**
 * Which tool catalogue each HTTP MCP connection last listed (issue #391,
 * ADR-122).
 *
 * A client reads `tools/list` once and keeps it. When a deploy changes a
 * description or a schema, the client is still holding the old one, and the
 * only thing the specification gives a server to say so is
 * `notifications/tools/list_changed` on the connection's open stream. That
 * stream is dropped by the very restart that brought the new catalogue, so
 * the process that sees the client reconnect is not the one that answered its
 * `tools/list` -- which is why the answer is kept in Redis and not in a `Map`.
 *
 * Keyed by account _and_ session id, like the subscriptions in
 * `McpStreamsService`: the session id is a client-supplied header.
 */
export interface ToolListLedger {
  /** The fingerprint this connection last listed, or `null` when unknown. */
  seen(userId: string, sessionId: string): Promise<string | null>;
  remember(userId: string, sessionId: string, fingerprint: string): Promise<void>;
  close(): Promise<void>;
}

/** Injection token, so a unit test can hand `McpStreamsService` a ledger in memory. */
export const TOOL_LIST_LEDGER = Symbol('TOOL_LIST_LEDGER');

/**
 * How long a connection's entry is kept after its last `tools/list`.
 *
 * Long enough for a client that keeps one session for weeks, short enough
 * that a client which never comes back does not leave its key behind forever.
 */
const LEDGER_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * How long a lookup may take. A stream opening is not worth waiting on Redis
 * for: past this the answer is "unknown", and unknown notifies nobody.
 */
const COMMAND_TIMEOUT_MS = 1000;

export class RedisToolListLedger implements ToolListLedger {
  private connection: Redis | null = null;

  constructor(
    private readonly redisUrl: string,
    private readonly logger: Logger,
  ) {}

  async seen(userId: string, sessionId: string): Promise<string | null> {
    try {
      return await this.redis().get(keyFor(userId, sessionId));
    } catch (error) {
      this.logger.warn('MCP tool list ledger could not be read', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async remember(userId: string, sessionId: string, fingerprint: string): Promise<void> {
    try {
      await this.redis().set(keyFor(userId, sessionId), fingerprint, 'EX', LEDGER_TTL_SECONDS);
    } catch (error) {
      // A missed entry costs one notification that is not sent; the client
      // still has its manual refresh. Nothing about the request it answered
      // has failed.
      this.logger.warn('MCP tool list ledger could not be written', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async close(): Promise<void> {
    if (this.connection !== null) await closeConnection(this.connection);
  }

  /**
   * Opened on first use rather than at boot: most API processes never see an
   * HTTP MCP client, and a connection they never use is one more thing to
   * keep alive. A command fails fast instead of queueing while Redis is away,
   * because the caller treats a failure as "unknown".
   */
  private redis(): Redis {
    if (this.connection === null) {
      const connection = createRedisConnection(this.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        commandTimeout: COMMAND_TIMEOUT_MS,
      });
      // Reported where a command fails (`seen`, `remember`); an unhandled
      // `error` event would only print the same thing again without context.
      connection.on('error', () => undefined);
      this.connection = connection;
    }
    return this.connection;
  }
}

function keyFor(userId: string, sessionId: string): string {
  return `exocortex:mcp:tool-list:${userId}:${sessionId}`;
}
