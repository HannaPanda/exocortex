import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createFetchApiClient } from './client.js';
import { databaseQueryTool } from './tools/database-rows.js';
import { projectBuildsTool, projectReadFileTool } from './tools/projects.js';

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
      // A query or a fragment in the path itself (issue #421).
      '/api/documents/x?limit=1',
      '/api/documents/x/rows/query?',
      '/api/documents/x#rows',
    ]) {
      await expect(
        client.request({ method: 'GET', path, responseSchema: z.object({}) }),
        path,
      ).rejects.toThrow(/Refusing a request path/);
    }
  });
});

/**
 * A value a tool sends as a query parameter stays that parameter (issue
 * #421): it goes through the client's `query` object, which encodes it, and
 * never into the path by hand, where a `&` or a `#` in it would become a
 * parameter or a fragment of its own.
 */
async function urlsReached(
  run: (client: ReturnType<typeof createFetchApiClient>) => Promise<unknown>,
): Promise<URL[]> {
  const reached: URL[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    reached.push(new URL(String(url)));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const client = createFetchApiClient({
      baseUrl: 'http://127.0.0.1:1',
      appUrl: 'http://127.0.0.1:1',
      token: 'svc_x',
    });
    await run(client).catch(() => undefined);
  } finally {
    globalThis.fetch = original;
  }
  return reached;
}

describe('a value a tool sends as a query parameter', () => {
  it('arrives as exactly that parameter, whatever it holds', async () => {
    const path = 'kapitel/a&projectId=other#teil+1 b.tex';
    const [url] = await urlsReached((client) =>
      projectReadFileTool.run(client, { projectId: 'c8vq3x9k2m1n0p7r', path }),
    );
    expect(url?.pathname).toBe('/api/projects/c8vq3x9k2m1n0p7r/file');
    expect(url?.hash).toBe('');
    expect([...(url?.searchParams.keys() ?? [])]).toEqual(['path']);
    expect(url?.searchParams.get('path')).toBe(path);
  });

  it('is left out when the tool was not given one', async () => {
    const [url] = await urlsReached((client) =>
      projectBuildsTool.run(client, { workspaceId: 'w8vq3x9k2m1n0p7r' }),
    );
    expect(url?.pathname).toBe('/api/workspaces/w8vq3x9k2m1n0p7r/projects/builds');
    expect(url?.search).toBe('');
  });

  it('is never spliced into a path by hand anywhere in the catalogue', () => {
    const tools = join(dirname(fileURLToPath(import.meta.url)), 'tools');
    // Interpolations are blanked first, so `${a ?? b}` is not taken for a query.
    const handBuilt = /`[^`]*[?&][A-Za-z][A-Za-z0-9_]*=|path:\s*`[^`]*\?/u;
    const offenders = readdirSync(tools)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .filter((name) =>
        handBuilt.test(readFileSync(join(tools, name), 'utf8').replace(/\$\{[^}]*\}/gu, 'x')),
      );
    expect(offenders).toEqual([]);
  });
});
