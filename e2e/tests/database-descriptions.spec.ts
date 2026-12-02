import { type APIRequestContext, expect, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

/** One tool call over the HTTP transport, confirmed once when it asks to be. */
async function callTool(
  request: APIRequestContext,
  secret: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  let text = '';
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
    const result = ((await response.json()) as { result: ToolResult }).result;
    text = result.content.map((part) => part.text).join('\n');
    expect(result.isError ?? false, text).toBe(false);
    if (!/bestätig/i.test(text)) return text;
  }
  return text;
}

test.describe('describing a column and a database (issue #341)', () => {
  test('a column shows its description as the header tooltip and edits it in its menu', async ({
    page,
    baseURL,
  }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const databaseId = await createDatabase(page, `Beschreibung ${Date.now().toString(36)}`);
    const headers = { origin: baseURL ?? '' };
    const created = await page.request.post(`/api/documents/${databaseId}/properties`, {
      headers,
      data: { type: 'TEXT', name: 'Zusammenfassung', description: 'Zwei Sätze zum Dokument' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const propertyId = ((await created.json()) as { id: string }).id;
    await page.reload();

    const trigger = page.getByTestId(`property-menu-${propertyId}`);
    await expect(page.getByTestId(`property-description-marker-${propertyId}`)).toBeVisible({
      timeout: 15_000,
    });
    await trigger.hover();
    await expect(page.getByTestId(`property-description-tooltip-${propertyId}`)).toHaveText(
      'Zwei Sätze zum Dokument',
    );

    // The click still opens the menu, which reads the description first.
    await trigger.click();
    await expect(page.getByTestId(`property-description-text-${propertyId}`)).toHaveText(
      'Zwei Sätze zum Dokument',
    );
    await page.getByTestId(`property-description-edit-${propertyId}`).click();
    await page.getByTestId('property-description-input').fill('Worum es im Dokument geht');
    await page.getByTestId('property-description-save').click();
    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/documents/${databaseId}/properties`);
        const { properties } = (await response.json()) as {
          properties: { id: string; description?: string | null }[];
        };
        return properties.find((property) => property.id === propertyId)?.description;
      })
      .toBe('Worum es im Dokument geht');

    await page.request.delete(`/api/documents/${databaseId}`, { headers });
  });

  test('a database is described under its title, hidden, shown, and set through MCP', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const databaseId = await createDatabase(page, `Dokumente ${Date.now().toString(36)}`);
    const origin = baseURL ?? '';
    const headers = { origin };
    await expect(page.getByTestId('database-shell')).toBeVisible({ timeout: 15_000 });
    // A database nobody described shows nothing.
    await expect(page.getByTestId('database-description')).toHaveCount(0);

    await page.getByTestId('view-actions').click();
    await page.getByTestId('database-description-edit').click();
    await page.getByTestId('database-description-input').fill('Alle Dokumente');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByTestId('database-description')).toHaveText('Alle Dokumente', {
      timeout: 15_000,
    });

    await page.getByTestId('view-actions').click();
    await page.getByTestId('database-description-toggle').click();
    await expect(page.getByTestId('database-description')).toHaveCount(0, { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId('database-shell')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('database-description')).toHaveCount(0);

    const tokenResponse = await page.request.post('/api/me/api-tokens', {
      data: {
        name: `MCP Beschreibung ${Date.now().toString(36)}`,
        scopes: ['read', 'write'],
        expiresInDays: 1,
      },
      headers,
    });
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);
    const { secret, token } = (await tokenResponse.json()) as {
      secret: string;
      token: { id: string };
    };
    try {
      expect(
        await callTool(page.request, secret, 'exo_database_schema', { documentId: databaseId }),
      ).toContain('Beschreibung (ausgeblendet): Alle Dokumente');
      expect(
        await callTool(page.request, secret, 'exo_database_description_set', {
          documentId: databaseId,
          description: 'Alle Dokumente aus dem Archiv',
          hidden: false,
        }),
      ).toContain('Beschreibung: Alle Dokumente aus dem Archiv');
      await page.reload();
      await expect(page.getByTestId('database-description')).toHaveText(
        'Alle Dokumente aus dem Archiv',
        { timeout: 15_000 },
      );
    } finally {
      await page.request.delete(`/api/documents/${databaseId}`, { headers });
      await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers });
    }
  });
});
