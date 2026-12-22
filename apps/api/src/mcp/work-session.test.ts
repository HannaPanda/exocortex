import { describe, expect, it } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { SESSION_MAX_MS, type SessionStore, workSessionId } from './work-session';

const logger = createLogger({ name: 'work-session-test', level: 'silent' });
const client = { userId: 'u', credentialId: 'oauth:c', endpoint: 'mcp', label: 'probe 1.0' };

function memoryStore(overrides: Partial<SessionStore> = {}): SessionStore {
  let stored: string | null = null;
  return {
    touch: async () => stored,
    write: async (_key, value, _ttl, onlyNew) => {
      if (onlyNew && stored !== null) return false;
      stored = value;
      return true;
    },
    close: async () => {},
    ...overrides,
  };
}

describe('workSessionId', () => {
  it('keeps one session and begins another after twelve hours', async () => {
    const store = memoryStore();
    const first = await workSessionId(store, client, logger, 0);
    expect(await workSessionId(store, client, logger, SESSION_MAX_MS - 1)).toBe(first);
    const second = await workSessionId(store, client, logger, SESSION_MAX_MS);
    expect(second).not.toBe(first);
    expect(await workSessionId(store, client, logger, SESSION_MAX_MS + 1)).toBe(second);
  });

  it('gives calls that arrive together the same session', async () => {
    const store = memoryStore();
    const ids = await Promise.all(
      [1, 2, 3].map((now) => workSessionId(store, client, logger, now)),
    );
    expect(new Set(ids).size).toBe(1);
  });

  it('answers without a store, one session per call', async () => {
    const store = memoryStore({ touch: () => Promise.reject(new Error('gone')) });
    const first = await workSessionId(store, client, logger);
    expect(first).toMatch(/^http-/);
    expect(await workSessionId(store, client, logger)).not.toBe(first);
  });
});
