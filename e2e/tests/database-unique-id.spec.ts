import { expect, test } from '@playwright/test';

import {
  addRowAndClosePeek,
  createDatabase,
  requireSeedCredentials,
  workspaceIdFrom,
} from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface Row {
  document: { id: string; title: string };
  values: { propertyId: string; value: unknown }[];
}

function numberOf(row: Row, propertyId: string): unknown {
  return row.values.find((entry) => entry.propertyId === propertyId)?.value ?? null;
}

test.describe('a unique id column (issue #339)', () => {
  test('numbers the rows, takes a prefix and a start, gives copies a new number and is found by its id', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);

    const databaseId = await createDatabase(page, `Archiv ${Date.now().toString(36)}`);
    await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
    await addRowAndClosePeek(page);
    await addRowAndClosePeek(page);

    // The column numbers the rows already there, in the order they were made.
    await page.getByTestId('add-property').click();
    await page.getByPlaceholder('Name der Eigenschaft').fill('Nr');
    await page.getByTestId('property-type-select').click();
    await page.getByRole('option', { name: 'Eindeutige ID', exact: true }).click();
    await page.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    const header = page.locator('th', { hasText: 'Nr' });
    await expect(header).toBeVisible({ timeout: 15_000 });

    const cells = page.locator('[data-testid^="database-row-"] [data-testid="readonly-cell"]');
    await expect(cells).toHaveText(['1', '2'], { timeout: 15_000 });

    // A prefix and the next number, set from the column menu.
    await header.locator('[data-testid^="property-menu-"]').click();
    await page.locator('[data-testid^="property-unique-id-"]').click();
    await page.getByTestId('unique-id-prefix').fill('DA');
    await page.getByTestId('unique-id-next').fill('120');
    await page.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(cells).toHaveText(['DA-1', 'DA-2'], { timeout: 15_000 });

    const properties = await page.request.get(`/api/documents/${databaseId}/properties`);
    const property = (
      (await properties.json()) as {
        properties: { id: string; type: string; nextNumber?: number }[];
      }
    ).properties.find((entry) => entry.type === 'UNIQUE_ID');
    expect(property?.nextNumber).toBe(120);
    const propertyId = property!.id;

    // Several rows at once, and none shares a number.
    const created = await Promise.all(
      ['A', 'B', 'C', 'D'].map(async (title) => {
        const response = await page.request.post(`/api/documents/${databaseId}/rows`, {
          data: { title },
        });
        expect(response.ok()).toBe(true);
        return (await response.json()) as Row;
      }),
    );
    const numbers = created.map((row) => numberOf(row, propertyId) as number);
    expect([...numbers].sort((a, b) => a - b)).toEqual([120, 121, 122, 123]);

    // A copy gets the next number, never the source's.
    const source = created[0]!;
    const duplicate = await page.request.post(`/api/documents/${databaseId}/rows/duplicate`, {
      data: { rowIds: [source.document.id] },
    });
    expect(duplicate.ok()).toBe(true);
    const copy = ((await duplicate.json()) as { rows: Row[] }).rows[0]!;
    expect(numberOf(copy, propertyId)).toBe(124);

    // The number cannot be written, and an import cannot take a given one.
    const written = await page.request.patch(`/api/documents/${source.document.id}/values`, {
      data: { values: [{ propertyId, value: 7 }] },
    });
    expect(written.status()).toBe(422);
    const taken = await page.request.post(`/api/documents/${databaseId}/rows`, {
      data: { title: 'Import', values: [{ propertyId, value: 'DA-121' }] },
    });
    expect(taken.status()).toBe(409);

    // Sorted by number, newest first.
    const sorted = await page.request.post(`/api/documents/${databaseId}/rows/query`, {
      data: { sorts: [{ propertyId, direction: 'desc' }], limit: 3 },
    });
    const sortedRows = ((await sorted.json()) as { rows: Row[] }).rows;
    expect(sortedRows.map((row) => numberOf(row, propertyId))).toEqual([124, 123, 122]);

    // The search finds a row by its id once the row is indexed.
    const target = created.find((row) => numberOf(row, propertyId) === 122)!;
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent('DA-122')}`,
          );
          const body = (await response.json()) as { results: { documentId: string }[] };
          return body.results[0]?.documentId ?? null;
        },
        { timeout: 30_000 },
      )
      .toBe(target.document.id);
  });
});
