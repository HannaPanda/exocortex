import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** One tool call over the HTTP transport, the confirmation of a write included. */
async function callTool(
  request: APIRequestContext,
  secret: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  let result: ToolResult | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await request.post('/api/mcp', {
      headers: { authorization: `Bearer ${secret}` },
      data: {
        jsonrpc: '2.0',
        id: attempt + 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    });
    expect(response.status(), await response.text()).toBe(200);
    result = ((await response.json()) as { result: ToolResult }).result;
    const text = result.content.map((part) => part.text).join('\n');
    if (!/bestätig/i.test(text)) return result;
  }
  return result!;
}

function textOf(result: ToolResult): string {
  return result.content.map((part) => part.text).join('\n');
}

async function mintToken(
  page: Page,
  origin: string,
  scopes: string[],
): Promise<{ secret: string; id: string }> {
  const response = await page.request.post('/api/me/api-tokens', {
    data: {
      name: `Lesende POSTs ${scopes.join('+')} ${Date.now().toString(36)}`,
      scopes,
      expiresInDays: 1,
    },
    headers: { origin },
  });
  expect(response.status(), await response.text()).toBe(201);
  const body = (await response.json()) as { secret: string; token: { id: string } };
  return { secret: body.secret, id: body.token.id };
}

/**
 * Issue #399: a read that travels as a POST because its question is in the
 * body (a database query, a saved search's preview, a parent suggestion) is
 * a read by class, so a token that may only read, or only propose, gets an
 * answer. A POST that writes, or one that spends a model call, still needs
 * `write`.
 */
test.describe('reading POSTs with a narrow token (issue #399)', () => {
  test('a read and a propose token can query, preview and ask, never write', async ({
    page,
    playwright,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const origin = new URL(page.url()).origin;

    const writer = await mintToken(page, origin, ['read', 'write']);
    const reader = await mintToken(page, origin, ['read']);
    const proposer = await mintToken(page, origin, ['propose']);
    // The page's own context carries the session cookie, which would answer
    // for the token; the bearer has to arrive alone.
    const bare = await playwright.request.newContext({
      baseURL: origin,
      storageState: { cookies: [], origins: [] },
    });
    let databaseId: string | null = null;
    try {
      const created = await callTool(page.request, writer.secret, 'exo_database_create', {
        workspaceId,
        title: `Lesende POSTs ${Date.now().toString(36)}`,
        properties: [{ type: 'TEXT', name: 'Notiz' }],
      });
      expect(created.isError ?? false, textOf(created)).toBe(false);
      databaseId = (created.structuredContent as { document: { id: string } }).document.id;
      const row = await callTool(page.request, writer.secret, 'exo_database_row_create', {
        documentId: databaseId,
        title: 'Erste Zeile',
      });
      expect(row.isError ?? false, textOf(row)).toBe(false);

      for (const token of [reader, proposer]) {
        const headers = { authorization: `Bearer ${token.secret}` };

        const query = await bare.post(`/api/documents/${databaseId}/rows/query`, {
          headers,
          data: {},
        });
        expect(query.ok(), await query.text()).toBe(true);
        const rows = ((await query.json()) as { rows: { document: { title: string } }[] }).rows;
        expect(rows.map((entry) => entry.document.title)).toContain('Erste Zeile');

        const preview = await bare.post(`/api/workspaces/${workspaceId}/saved-queries/preview`, {
          headers,
          data: { definition: { text: 'Lesende POSTs', textMode: 'KEYWORD' } },
        });
        expect(preview.ok(), await preview.text()).toBe(true);

        const parent = await bare.post(`/api/workspaces/${workspaceId}/documents/suggest-parent`, {
          headers,
          data: { title: 'Lesende POSTs' },
        });
        expect(parent.ok(), await parent.text()).toBe(true);

        // The same read through the tool, which is what a run or a client sees.
        const viaTool = await callTool(bare, token.secret, 'exo_database_query', {
          documentId: databaseId,
        });
        expect(viaTool.isError ?? false, textOf(viaTool)).toBe(false);
        expect(textOf(viaTool)).toContain('Erste Zeile');

        // Writing a row stays a write.
        const write = await bare.post(`/api/documents/${databaseId}/rows`, {
          headers,
          data: { title: 'Darf nicht entstehen' },
        });
        expect(write.status(), await write.text()).toBe(403);
        expect(((await write.json()) as { code: string }).code).toBe(
          'api_token_insufficient_scope',
        );

        // A short AI answer is paid for, so it stays a write by class; the
        // guard refuses it before any model is asked.
        const answer = await bare.post(`/api/workspaces/${workspaceId}/search/answer`, {
          headers,
          data: { q: 'Lesende POSTs' },
        });
        expect(answer.status(), await answer.text()).toBe(403);
      }
    } finally {
      if (databaseId !== null) {
        await page.request.delete(`/api/documents/${databaseId}`, { headers: { origin } });
      }
      for (const token of [writer, reader, proposer]) {
        await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers: { origin } });
      }
      await bare.dispose();
    }
  });
});
