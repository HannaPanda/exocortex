import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createFetchApiClient } from './client.js';
import { databaseQueryTool } from './tools/database-rows.js';

/**
 * An identifier a tool puts into a path stays one segment of that path (issue
 * #420). A tool's own flags (whether it writes, which domain it is in) are
 * what the tool loop decides by, so the route it reaches has to be the route
 * it names, whatever identifier a caller hands it. Proven against the real
 * client, because the client is where a path becomes an address.
 */
async function pathsReached(input: Record<string, unknown>): Promise<string[]> {
  const reached: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    reached.push(new URL(String(url)).pathname);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const client = createFetchApiClient({
      baseUrl: 'http://127.0.0.1:1',
      appUrl: 'http://127.0.0.1:1',
      token: 'svc_x',
    });
    await databaseQueryTool.run(client, input).catch(() => undefined);
  } finally {
    globalThis.fetch = original;
  }
  return reached;
}

describe('an identifier in a tool’s path', () => {
  it('reaches the route the tool names, or nothing at all', async () => {
    for (const documentId of [
      'abc/../../workspaces/w1/documents?',
      '../../workspaces/w1/automations#',
      'w1%2F..%2F..%2Fme',
      'w1\\..\\..\\me\\api-tokens',
      'a b c d e f g h',
    ]) {
      const reached = await pathsReached({ documentId });
      for (const path of reached) {
        expect(path, documentId).toMatch(/^\/api\/documents\/[^/]+\/(rows\/query|properties)$/);
      }
    }
  });

  it('still reaches its route with an ordinary identifier', async () => {
    const reached = await pathsReached({ documentId: 'c8vq3x9k2m1n0p7r' });
    expect(reached.sort()).toEqual([
      '/api/documents/c8vq3x9k2m1n0p7r/properties',
      '/api/documents/c8vq3x9k2m1n0p7r/rows/query',
    ]);
  });
});

describe('the client', () => {
  it('refuses a path that would resolve into another route', async () => {
    const client = createFetchApiClient({
      baseUrl: 'http://127.0.0.1:1',
      appUrl: 'http://127.0.0.1:1',
      token: 'svc_x',
    });
    for (const path of [
      '/api/documents/x/../../me/api-tokens',
      '/api/documents/x/%2E%2E/%2e%2e/me',
      '/api/documents/x/./rows/query',
      '/api/documents/x\\..\\me',
    ]) {
      await expect(
        client.request({ method: 'GET', path, responseSchema: z.object({}) }),
        path,
      ).rejects.toThrow(/Refusing a request path/);
    }
  });
});
