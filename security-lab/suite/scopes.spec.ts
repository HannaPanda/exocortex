/**
 * What a credential may do, and where (issue #181; ADR-044, ADR-070, ADR-120).
 *
 * All five tokens belong to Alpha's owner, who may do everything in Alpha.
 * So whatever a token is refused here is refused because of the token, not
 * because of the person behind it.
 */
import { expect, test } from '@playwright/test';

import { expectRefused } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import { LAB_ORIGIN } from '../src/lab-constants.mjs';
import { labRequest, type Principal } from '../src/lab-http';

const token = (name: 'read' | 'propose' | 'write' | 'confined' | 'mcp'): Principal => ({
  kind: 'bearer',
  token: fixtures().tokens[name].secret,
});

test.describe('read', () => {
  test('reads', async () => {
    const page = fixtures().pages.alphaPrivate;
    expect((await labRequest(token('read'), 'GET', `/api/documents/${page}`)).status).toBe(200);
  });

  test('cannot create, change, comment, delete or mint a token', async () => {
    const { alphaPrivate } = fixtures().pages;
    const { alpha } = fixtures().workspaces;
    expectRefused(
      await labRequest(token('read'), 'POST', `/api/workspaces/${alpha}/documents`, {
        body: { title: 'By read' },
      }),
      'create',
    );
    expectRefused(
      await labRequest(token('read'), 'PATCH', `/api/documents/${alphaPrivate}`, {
        body: { title: 'By read' },
      }),
      'rename',
    );
    expectRefused(
      await labRequest(token('read'), 'POST', `/api/documents/${alphaPrivate}/comments`, {
        body: { body: 'By read' },
      }),
      'comment',
    );
    expectRefused(
      await labRequest(token('read'), 'POST', `/api/documents/${alphaPrivate}/archive`),
      'archive',
    );
    expectRefused(
      await labRequest(token('read'), 'POST', '/api/me/api-tokens', {
        body: { name: 'minted', scopes: ['write'] },
      }),
      'mint a token',
    );
  });

  test('cannot reach outside the deployment for a link title (issue #420)', async () => {
    const { alpha } = fixtures().workspaces;
    expectRefused(
      await labRequest(token('read'), 'POST', `/api/workspaces/${alpha}/research/link-title`, {
        body: { url: 'https://example.org/' },
      }),
      'link title',
    );
  });
});

test.describe('propose (ADR-070)', () => {
  test('may propose a change set', async () => {
    const { alpha } = fixtures().workspaces;
    const created = await labRequest<{ id?: string; changeset?: { id: string } }>(
      token('propose'),
      'POST',
      `/api/workspaces/${alpha}/changesets`,
      { body: { title: 'Proposed by the lab' } },
    );
    expect(created.status, created.text).toBe(201);
  });

  test('cannot change a page itself, nor decide its own proposal', async () => {
    const { alpha } = fixtures().workspaces;
    const { alphaPrivate } = fixtures().pages;
    expectRefused(
      await labRequest(token('propose'), 'POST', `/api/workspaces/${alpha}/documents`, {
        body: { title: 'By propose' },
      }),
      'create',
    );
    expectRefused(
      await labRequest(token('propose'), 'PATCH', `/api/documents/${alphaPrivate}`, {
        body: { title: 'By propose' },
      }),
      'rename',
    );
    const created = await labRequest<{ id?: string; changeset?: { id: string } }>(
      token('propose'),
      'POST',
      `/api/workspaces/${alpha}/changesets`,
      { body: { title: 'Decided by nobody' } },
    );
    const id = created.json?.changeset?.id ?? created.json?.id;
    expect(id, created.text).toBeTruthy();
    expectRefused(
      await labRequest(token('propose'), 'POST', `/api/changesets/${id}/apply`, { body: {} }),
      'apply',
    );
  });
});

test.describe('write', () => {
  test('writes (the positive control for the refusals above)', async () => {
    const { alpha } = fixtures().workspaces;
    const created = await labRequest(token('write'), 'POST', `/api/workspaces/${alpha}/documents`, {
      body: { title: 'Written by the write token' },
    });
    expect(created.status, created.text).toBe(201);
  });

  test('cannot manage tokens: that takes admin', async () => {
    expectRefused(
      await labRequest(token('write'), 'POST', '/api/me/api-tokens', {
        body: { name: 'minted', scopes: ['admin'] },
      }),
      'mint a token',
    );
  });

  test('is judged by the route that answers, however the path is spelled (issue #420)', async () => {
    const { alpha } = fixtures().workspaces;
    for (const path of ['/api/me/%61pi-tokens', '/api/%6De/api-tokens']) {
      expectRefused(
        await labRequest(token('write'), 'POST', path, {
          body: { name: 'minted', scopes: ['admin'] },
        }),
        `mint a token at ${path}`,
      );
    }
    expectRefused(
      await labRequest(token('write'), 'POST', `/api/workspaces/${alpha}/%61utomations`, {
        body: { name: 'Standing decision' },
      }),
      'a standing decision',
    );
  });
});

test.describe('page confinement (ADR-044)', () => {
  test('reaches the granted branch', async () => {
    const { alphaShared, alphaSharedChild } = fixtures().pages;
    expect(
      (await labRequest(token('confined'), 'GET', `/api/documents/${alphaShared}`)).status,
    ).toBe(200);
    expect(
      (await labRequest(token('confined'), 'GET', `/api/documents/${alphaSharedChild}`)).status,
    ).toBe(200);
  });

  test('reaches nothing above or beside it, for reading or writing', async () => {
    const { alphaRoot, alphaPrivate } = fixtures().pages;
    const { alpha } = fixtures().workspaces;
    expectRefused(
      await labRequest(token('confined'), 'GET', `/api/documents/${alphaRoot}`),
      'parent',
    );
    expectRefused(
      await labRequest(token('confined'), 'GET', `/api/documents/${alphaPrivate}`),
      'sibling',
    );
    expectRefused(
      await labRequest(token('confined'), 'PATCH', `/api/documents/${alphaPrivate}`, {
        body: { title: 'Escaped' },
      }),
      'rename the sibling',
    );
    expectRefused(
      await labRequest(
        token('confined'),
        'GET',
        `/api/attachments/${fixtures().attachments.text}/download`,
      ),
      'a file of the sibling',
    );
    expectRefused(
      await labRequest(token('confined'), 'POST', `/api/workspaces/${alpha}/documents`, {
        body: { title: 'At the top', parentId: null },
      }),
      'create at the top of the workspace',
    );
    const tree = await labRequest(
      token('confined'),
      'GET',
      `/api/workspaces/${alpha}/documents/tree`,
    );
    expect(tree.text).not.toContain(alphaPrivate);
  });
});

/** One JSON-RPC call to `POST /api/mcp`; the answer may come as JSON or as one SSE event. */
async function mcp(
  principal: Principal,
  method: string,
  params: Record<string, unknown>,
): Promise<{
  status: number;
  result?: { isError?: boolean; content?: { text?: string }[] };
  error?: unknown;
}> {
  const response = await labRequest(principal, 'POST', '/api/mcp', {
    body: { jsonrpc: '2.0', id: 1, method, params },
    headers: { accept: 'application/json, text/event-stream' },
  });
  let payload: unknown = response.json;
  if (payload === null) {
    const data = response.text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('');
    payload = data.length > 0 ? JSON.parse(data) : {};
  }
  return { status: response.status, ...(payload as object) };
}

const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'exocortex-security-lab', version: '1' },
};

/** True when a tool call was refused, whichever way the refusal is spelled. */
function refusedCall(answer: Awaited<ReturnType<typeof mcp>>): boolean {
  return answer.status >= 400 || answer.error !== undefined || answer.result?.isError === true;
}

test.describe('MCP over HTTP (ADR-018)', () => {
  test('a token opens a session and lists tools', async () => {
    const initialized = await mcp(token('mcp'), 'initialize', INITIALIZE);
    expect(initialized.status).toBe(200);
    const tools = await mcp(token('mcp'), 'tools/list', {});
    expect(tools.status).toBe(200);
  });

  test('no credential, or a cookie, is refused', async () => {
    expect((await mcp({ kind: 'anonymous' }, 'initialize', INITIALIZE)).status).toBe(401);
    const cookie: Principal = { kind: 'cookie', cookie: fixtures().sessions.ownerA };
    expect((await mcp(cookie, 'initialize', INITIALIZE)).status).toBe(401);
  });

  test('a tool reaches what the token reaches, not what its owner reaches', async () => {
    const { alphaShared, alphaPrivate } = fixtures().pages;
    const inside = await mcp(token('confined'), 'tools/call', {
      name: 'exo_page_read',
      arguments: { documentId: alphaShared },
    });
    expect(refusedCall(inside), JSON.stringify(inside).slice(0, 300)).toBe(false);
    const outside = await mcp(token('confined'), 'tools/call', {
      name: 'exo_page_read',
      arguments: { documentId: alphaPrivate },
    });
    expect(refusedCall(outside), 'reading outside the branch').toBe(true);
  });

  test('a read token cannot write through a tool', async () => {
    const page = fixtures().pages.alphaPrivate;
    const answer = await mcp(token('read'), 'tools/call', {
      name: 'exo_page_rename',
      arguments: { documentId: page, title: 'Renamed over MCP' },
    });
    expect(refusedCall(answer), JSON.stringify(answer).slice(0, 300)).toBe(true);
    const still = await labRequest<{ title?: string }>(
      { kind: 'cookie', cookie: fixtures().sessions.ownerA },
      'GET',
      `/api/documents/${page}`,
    );
    expect(still.json?.title ?? '').not.toBe('Renamed over MCP');
  });

  test('the endpoint is not reachable from a foreign origin with a cookie', async () => {
    // A browser on another site could send the cookie along; the endpoint
    // takes bearer credentials only, so the cookie buys nothing.
    const response = await fetch(`${LAB_ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://attacker.invalid',
        cookie: fixtures().sessions.ownerA,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INITIALIZE }),
    });
    expect(response.status).toBe(401);
  });
});

/**
 * Marking stored foreign text as safe (issue #430, ADR-096 addendum) lifts
 * the lock that keeps a document a run has read from making it write. So it
 * is the person's at the browser: every bearer credential of the very owner
 * who may read the list is refused by code, a confined one may not even
 * read the list, and the owner's browser session gets past the door.
 */
test.describe('marking foreign content as safe', () => {
  const body = {
    kind: 'file',
    subjectId: 'labnotanattachment0001',
    propertyId: null,
    fingerprint: 'a'.repeat(64),
  };

  test('is refused to every token, by code, and reading the list is not', async () => {
    for (const name of ['write', 'mcp'] as const) {
      const answer = await labRequest<{ code?: string }>(
        token(name),
        'POST',
        '/api/me/foreign-content/marks',
        { body },
      );
      expect({ name, status: answer.status, code: answer.json?.code }).toEqual({
        name,
        status: 403,
        code: 'foreign_mark_human_only',
      });
      expect((await labRequest(token(name), 'GET', '/api/me/foreign-content')).status).toBe(200);
    }
    expectRefused(
      await labRequest(token('read'), 'POST', '/api/me/foreign-content/marks', { body }),
      'mark with a read token',
    );
    expectRefused(
      await labRequest(token('confined'), 'GET', '/api/me/foreign-content'),
      'read the whole account’s list with a confined token',
    );
  });

  test("passes the person's browser session, which then finds nothing to mark", async () => {
    const answer = await labRequest<{ code?: string }>(
      { kind: 'cookie', cookie: fixtures().sessions.ownerA },
      'POST',
      '/api/me/foreign-content/marks',
      { body },
    );
    expect({ status: answer.status, code: answer.json?.code }).toEqual({
      status: 404,
      code: 'foreign_mark_not_foreign',
    });
  });
});
