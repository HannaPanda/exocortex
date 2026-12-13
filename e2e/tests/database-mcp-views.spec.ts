import { type APIRequestContext, expect, test } from '@playwright/test';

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

/**
 * One tool call over the HTTP transport. A mutating tool may ask for the same
 * call a second time as its confirmation; that second call is sent here.
 */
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

test.describe('building a database through MCP (issue #340)', () => {
  test('creates a choice column with its options, sets a view and reads it back', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const origin = new URL(page.url()).origin;

    const tokenResponse = await page.request.post('/api/me/api-tokens', {
      data: {
        name: `MCP Ansicht ${Date.now().toString(36)}`,
        scopes: ['read', 'write'],
        expiresInDays: 1,
      },
      headers: { origin },
    });
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);
    const { secret, token } = (await tokenResponse.json()) as {
      secret: string;
      token: { id: string };
    };

    let databaseId: string | null = null;
    try {
      const created = await callTool(page.request, secret, 'exo_database_create', {
        workspaceId,
        title: `MCP Ansicht ${Date.now().toString(36)}`,
        properties: [{ type: 'TEXT', name: 'Notiz' }],
      });
      expect(created.isError ?? false, textOf(created)).toBe(false);
      databaseId = (created.structuredContent as { document: { id: string } }).document.id;

      // The options come with the column, in one call and in order.
      const column = await callTool(page.request, secret, 'exo_database_property_create', {
        documentId: databaseId,
        type: 'SELECT',
        name: 'Status',
        options: [
          { label: 'Offen', color: 'gray' },
          { label: 'Erledigt', color: 'green' },
        ],
      });
      expect(column.isError ?? false, textOf(column)).toBe(false);
      const status = column.structuredContent as {
        id: string;
        options: { id: string; label: string }[];
      };
      expect(status.options.map((option) => option.label)).toEqual(['Offen', 'Erledigt']);

      const schema = await callTool(page.request, secret, 'exo_database_schema', {
        documentId: databaseId,
      });
      expect(textOf(schema)).toContain('Optionen: Offen (gray');
      const schemaData = schema.structuredContent as {
        properties: { id: string; name: string }[];
        views: { id: string }[];
      };
      const notizId = schemaData.properties.find((property) => property.name === 'Notiz')!.id;
      // A database made through the API has no view until somebody makes one.
      expect(schemaData.views).toHaveLength(0);
      const view = await callTool(page.request, secret, 'exo_database_view_create', {
        documentId: databaseId,
        type: 'TABLE',
        name: 'Offen',
      });
      const viewId = (view.structuredContent as { id: string }).id;

      // Status first, Notiz hidden, without inventing an orderKey.
      const updated = await callTool(page.request, secret, 'exo_database_view_update', {
        documentId: databaseId,
        viewId,
        sorts: [{ propertyId: 'title', direction: 'asc' }],
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: status.id, operator: 'equals', value: status.options[0]!.id }],
        },
        config: {
          rowHeight: 'medium',
          visibleProperties: [
            { propertyId: status.id, visible: true },
            { propertyId: notizId, visible: false },
          ],
        },
      });
      expect(updated.isError ?? false, textOf(updated)).toBe(false);

      const read = await callTool(page.request, secret, 'exo_database_view_get', {
        documentId: databaseId,
        viewId,
      });
      expect(read.isError ?? false, textOf(read)).toBe(false);
      const settings = read.structuredContent as {
        settings: {
          sorts: unknown;
          filters: { conditions: unknown[] };
          config: { rowHeight: string; visibleProperties: unknown };
        };
        columns: { name: string; visible: boolean }[];
      };
      expect(settings.settings.sorts).toEqual([{ propertyId: 'title', direction: 'asc' }]);
      expect(settings.settings.filters.conditions).toHaveLength(1);
      expect(settings.settings.config.rowHeight).toBe('medium');
      expect(settings.settings.config.visibleProperties).toEqual([
        { propertyId: status.id, visible: true, orderKey: '0000' },
        { propertyId: notizId, visible: false, orderKey: '0001' },
      ]);
      expect(settings.columns).toEqual([
        expect.objectContaining({ name: 'Status', visible: true }),
        expect.objectContaining({ name: 'Notiz', visible: false }),
      ]);
    } finally {
      if (databaseId !== null) {
        await page.request.delete(`/api/documents/${databaseId}`, { headers: { origin } });
      }
      await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers: { origin } });
    }
  });
});

test.describe('writing choices by name through MCP (issue #383)', () => {
  test('stores labels as option ids, refuses an unknown one and shows the cell', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const origin = new URL(page.url()).origin;

    const tokenResponse = await page.request.post('/api/me/api-tokens', {
      data: {
        name: `MCP Auswahl ${Date.now().toString(36)}`,
        scopes: ['read', 'write'],
        expiresInDays: 1,
      },
      headers: { origin },
    });
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);
    const { secret, token } = (await tokenResponse.json()) as {
      secret: string;
      token: { id: string };
    };

    let databaseId: string | null = null;
    try {
      const created = await callTool(page.request, secret, 'exo_database_create', {
        workspaceId,
        title: `MCP Auswahl ${Date.now().toString(36)}`,
        properties: [{ type: 'TEXT', name: 'Notiz' }],
      });
      expect(created.isError ?? false, textOf(created)).toBe(false);
      databaseId = (created.structuredContent as { document: { id: string } }).document.id;
      for (const column of [
        { type: 'SELECT', name: 'Sehstatus', labels: ['Gesehen', 'Offen'] },
        { type: 'MULTI_SELECT', name: 'Genre', labels: ['Science Fiction', 'Action'] },
      ]) {
        const result = await callTool(page.request, secret, 'exo_database_property_create', {
          documentId: databaseId,
          type: column.type,
          name: column.name,
          options: column.labels.map((label) => ({ label, color: 'gray' })),
        });
        expect(result.isError ?? false, textOf(result)).toBe(false);
      }
      await callTool(page.request, secret, 'exo_database_view_create', {
        documentId: databaseId,
        type: 'TABLE',
        name: 'Tabelle',
      });

      const row = await callTool(page.request, secret, 'exo_database_row_create', {
        documentId: databaseId,
        title: 'Arrival',
        values: { sehstatus: 'gesehen', Genre: ['Science Fiction', 'Action'] },
      });
      expect(row.isError ?? false, textOf(row)).toBe(false);
      expect(textOf(row)).toContain('Gesehen');
      expect(textOf(row)).toContain('Science Fiction, Action');
      const rowData = row.structuredContent as {
        document: { id: string };
        values: { propertyId: string; value: unknown }[];
        options: { id: string; label: string }[];
      };
      expect(rowData.options.map((option) => option.label)).toEqual([
        'Gesehen',
        'Science Fiction',
        'Action',
      ]);
      // Stored as the option's id, not as the label.
      const seenId = rowData.options[0]!.id;
      expect(rowData.values.some((entry) => entry.value === seenId)).toBe(true);

      const refused = await callTool(page.request, secret, 'exo_database_row_update', {
        rowId: rowData.document.id,
        values: [
          { propertyId: 'Notiz', value: 'darf nicht ankommen' },
          { propertyId: 'Sehstatus', value: 'Gesehn' },
        ],
      });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('database_option_unknown');
      expect(textOf(refused)).toContain('"Gesehen"');

      const found = await callTool(page.request, secret, 'exo_database_query', {
        documentId: databaseId,
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: 'Sehstatus', operator: 'equals', value: 'Gesehen' }],
        },
      });
      expect(found.isError ?? false, textOf(found)).toBe(false);
      expect(textOf(found)).toContain('Arrival');
      expect(textOf(found)).not.toContain('darf nicht ankommen');

      // The browser shows what was written.
      await page.goto(`/arbeitsbereich/${workspaceId}/seite/${databaseId}`);
      await expect(page.getByText('Gesehen', { exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText('Science Fiction', { exact: true }).first()).toBeVisible();
    } finally {
      if (databaseId !== null) {
        await page.request.delete(`/api/documents/${databaseId}`, { headers: { origin } });
      }
      await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers: { origin } });
    }
  });
});

interface RpcAnswer {
  result: Record<string, unknown>;
}

/** One JSON-RPC call on an MCP surface, with the session id it was given. */
async function rpc(
  request: APIRequestContext,
  secret: string,
  path: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcAnswer> {
  const response = await request.post(path, {
    headers: { authorization: `Bearer ${secret}` },
    data: { jsonrpc: '2.0', id: 1, method, params },
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as RpcAnswer;
}

interface ListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

test.describe('the tool contract a client is actually handed (issue #391)', () => {
  test('lists names and labels on both surfaces and announces a changed catalogue', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const origin = new URL(page.url()).origin;

    const tokenResponse = await page.request.post('/api/me/api-tokens', {
      data: {
        name: `MCP Vertrag ${Date.now().toString(36)}`,
        scopes: ['read'],
        expiresInDays: 1,
      },
      headers: { origin },
    });
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);
    const { secret, token } = (await tokenResponse.json()) as {
      secret: string;
      token: { id: string };
    };

    try {
      for (const path of ['/api/mcp', '/api/mcp/compact']) {
        const initialized = await rpc(page.request, secret, path, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'e2e-391', version: '1' },
        });
        // The flag is what makes a client listen for the notification at all.
        expect(initialized.result.capabilities).toMatchObject({ tools: { listChanged: true } });
        expect((initialized.result.serverInfo as { version: string }).version).toMatch(
          /\+tools\.[0-9a-f]{16}$/,
        );

        const listed = await rpc(page.request, secret, path, 'tools/list');
        const tools = new Map(
          (listed.result.tools as ListedTool[]).map((tool) => [tool.name, tool] as const),
        );

        // What the server sends, not what the source says: the object form
        // beside the list, a column by name, and words that say so.
        for (const name of [
          'exo_database_row_create',
          'exo_database_row_update',
          'exo_database_rows_update',
        ]) {
          const tool = tools.get(name);
          expect(tool, `${path} lists ${name}`).toBeDefined();
          expect(tool!.description).toContain('per Kennung oder Name');
          const values = (tool!.inputSchema.properties as Record<string, { anyOf: unknown[] }>)
            .values!;
          expect(values.anyOf.map((form) => (form as { type: string }).type)).toEqual([
            'array',
            'object',
          ]);
          const item = (values.anyOf[0] as { items: { properties: Record<string, unknown> } })
            .items;
          expect(item.properties.propertyId).toMatchObject({ minLength: 1, maxLength: 200 });
        }
        const query = tools.get('exo_database_query');
        expect(query, `${path} lists exo_database_query`).toBeDefined();
        expect(query!.description).toContain('Kennung oder der Name der Spalte');
        const sorts = (query!.inputSchema.properties as Record<string, unknown>).sorts as {
          items: { properties: Record<string, unknown> };
        };
        expect(sorts.items.properties.propertyId).toMatchObject({ minLength: 1, maxLength: 200 });
      }

      // The narrow surface ChatGPT uses opens its stream now, and asks a
      // client to wait past a restart before reconnecting.
      const abort = new AbortController();
      const stream = await fetch(`${origin}/api/mcp/compact`, {
        headers: { authorization: `Bearer ${secret}`, accept: 'text/event-stream' },
        signal: abort.signal,
      });
      try {
        expect(stream.status).toBe(200);
        expect(stream.headers.get('content-type')).toContain('text/event-stream');
        const reader = stream.body!.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toContain('retry: 10000');
      } finally {
        abort.abort();
      }
    } finally {
      await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers: { origin } });
    }
  });
});
