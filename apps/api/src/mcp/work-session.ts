import { createHash, randomUUID } from 'node:crypto';

import { type Logger } from '@exocortex/logger';

import { LazyRedis } from './lazy-redis';

/**
 * The working session of a client that names none (issue #444, ADR-150).
 *
 * Protocol revision 2026-07-28 has no session id, and the journal of ADR-022
 * still needs a unit for "what did this agent just change". So one is kept
 * here: everything one credential does as one client on one endpoint belongs
 * together until it has been quiet for half an hour.
 *
 * It is coarser than the id it replaces. Two windows of the same client,
 * signed in with the same credential and working at the same time, share one
 * session, because nothing on the wire tells them apart.
 */

/** How long a client may be quiet before its next call begins a new session. */
export const SESSION_QUIET_SECONDS = 30 * 60;

/** How long one session may last, for a client that is never quiet. */
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;

/** Who is calling, as far as a request says it. */
export interface ModernClient {
  userId: string;
  credentialId: string;
  /** Which endpoint: each lists another catalogue and writes other things. */
  endpoint: string;
  /** Name and version, as the client gives them. Unverified. */
  label: string | undefined;
}

/**
 * One client, for as long as it exists. Keys what a session is too short for:
 * the catalogue it last listed (ADR-122).
 */
export function modernClientKey(client: ModernClient): string {
  const material = JSON.stringify([client.credentialId, client.endpoint, client.label ?? '']);
  return `client-${createHash('sha256').update(material).digest('hex').slice(0, 32)}`;
}

/** The two commands this needs, so a unit test can do without Redis. */
export interface SessionStore {
  /** Reads a key and gives it another `ttlSeconds` to live. */
  touch(key: string, ttlSeconds: number): Promise<string | null>;
  /** Writes a key; with `onlyNew`, only when there is none, and says whether it did. */
  write(key: string, value: string, ttlSeconds: number, onlyNew: boolean): Promise<boolean>;
  close(): Promise<void>;
}

/** Injection token, for the same reason as `TOOL_LIST_LEDGER`. */
export const SESSION_STORE = Symbol('MCP_SESSION_STORE');

export class RedisSessionStore implements SessionStore {
  private readonly redis: LazyRedis;

  constructor(redisUrl: string) {
    this.redis = new LazyRedis(redisUrl);
  }

  async touch(key: string, ttlSeconds: number): Promise<string | null> {
    return this.redis.get().getex(key, 'EX', ttlSeconds);
  }

  async write(key: string, value: string, ttlSeconds: number, onlyNew: boolean): Promise<boolean> {
    const redis = this.redis.get();
    const answer = onlyNew
      ? await redis.set(key, value, 'EX', ttlSeconds, 'NX')
      : await redis.set(key, value, 'EX', ttlSeconds);
    return answer === 'OK';
  }

  async close(): Promise<void> {
    await this.redis.close();
  }
}

interface StoredSession {
  id: string;
  startedAt: number;
}

function readStored(value: string | null): StoredSession | null {
  const [startedAt, id] = value?.split(' ') ?? [];
  return id === undefined ? null : { id, startedAt: Number(startedAt) };
}

/**
 * The session this call belongs to, begun if there is none.
 *
 * Never fails: without Redis each call is a session of its own, which is what
 * a client that echoes no `Mcp-Session-Id` has always had.
 */
export async function workSessionId(
  store: SessionStore,
  client: ModernClient,
  logger: Logger,
  now: number = Date.now(),
): Promise<string> {
  const fresh = `http-${randomUUID()}`;
  const key = `exocortex:mcp:work-session:${client.userId}:${modernClientKey(client)}`;
  const value = `${String(now)} ${fresh}`;
  try {
    const running = readStored(await store.touch(key, SESSION_QUIET_SECONDS));
    if (running !== null && now - running.startedAt < SESSION_MAX_MS) return running.id;
    if (await store.write(key, value, SESSION_QUIET_SECONDS, running === null)) return fresh;
    // Another call of the same client was faster by a moment; this is its session.
    return readStored(await store.touch(key, SESSION_QUIET_SECONDS))?.id ?? fresh;
  } catch (error) {
    logger.warn('MCP work session could not be kept', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return fresh;
  }
}
