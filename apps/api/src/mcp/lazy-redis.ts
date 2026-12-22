import { closeConnection, createRedisConnection, type Redis } from '@exocortex/queue';

/**
 * How long a lookup may take. Neither a stream nor a request is worth holding
 * up for Redis: past this the answer is "unknown", and both callers have a
 * harmless one for that.
 */
const COMMAND_TIMEOUT_MS = 1000;

/**
 * A Redis connection opened on first use rather than at boot: most API
 * processes never see an HTTP MCP client, and a connection they never use is
 * one more thing to keep alive. A command fails fast instead of queueing while
 * Redis is away, because the caller treats a failure as "unknown".
 */
export class LazyRedis {
  private connection: Redis | null = null;

  constructor(private readonly redisUrl: string) {}

  get(): Redis {
    if (this.connection === null) {
      const connection = createRedisConnection(this.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        commandTimeout: COMMAND_TIMEOUT_MS,
      });
      // Reported where a command fails; an unhandled `error` event would only
      // print the same thing again without context.
      connection.on('error', () => undefined);
      this.connection = connection;
    }
    return this.connection;
  }

  async close(): Promise<void> {
    if (this.connection !== null) await closeConnection(this.connection);
  }
}
