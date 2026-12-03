import { expect, type Page, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface Fixture {
  databaseId: string;
  /** The row with an icon and an openable address. */
  withIconId: string;
  /** The row without an icon, holding an address of another scheme. */
  plainId: string;
}

/** A database with a URL column, one row with an icon and one without. */
async function databaseWithUrls(page: Page, baseURL: string | undefined): Promise<Fixture> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const databaseId = await createDatabase(page, `Adressen ${Date.now().toString(36)}`);
  await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
  const headers = { origin: baseURL ?? '' };
  const property = await page.request.post(`/api/documents/${databaseId}/properties`, {
    headers,
    data: { type: 'URL', name: 'Link' },
  });
  expect(property.ok(), await property.text()).toBe(true);
  const urlId = ((await property.json()) as { id: string }).id;

  const createRow = async (title: string, url: string): Promise<string> => {
    const response = await page.request.post(`/api/documents/${databaseId}/rows`, {
      headers,
      data: { title, values: [{ propertyId: urlId, value: url }] },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { document: { id: string } }).document.id;
  };
  const withIconId = await createRow('Mit Symbol', 'example.org/pfad');
  const plainId = await createRow('Ohne Symbol', 'javascript:alert(1)');
  const icon = await page.request.patch(`/api/documents/${withIconId}`, {
    headers,
    data: { icon: '🚀' },
  });
  expect(icon.ok(), await icon.text()).toBe(true);

  await page.reload();
  await expect(page.locator('[data-testid^="database-row-"]')).toHaveCount(2, { timeout: 15_000 });
  return { databaseId, withIconId, plainId };
}

test.describe('URL cells and row icons in a table (issue #348)', () => {
  test('a URL cell opens http(s) in a new tab and still edits on a click', async ({
    page,
    baseURL,
  }) => {
    const { databaseId, withIconId, plainId } = await databaseWithUrls(page, baseURL);

    const open = page.getByTestId(`database-row-${withIconId}`).getByTestId('cell-open-url');
    await expect(open).toHaveAttribute('href', 'https://example.org/pfad');
    await expect(open).toHaveAttribute('target', '_blank');
    await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
    // Another scheme gets no button at all.
    await expect(
      page.getByTestId(`database-row-${plainId}`).getByTestId('cell-open-url'),
    ).toHaveCount(0);

    // The value is still the editing button.
    await page.getByTestId(`database-row-${withIconId}`).getByTestId('cell-expand').click();
    await expect(page.locator('input[type="url"]')).toHaveValue('example.org/pfad');
    await page.keyboard.press('Escape');

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });

  test('the name shows a row icon until the view switches it off', async ({ page, baseURL }) => {
    const { databaseId, withIconId, plainId } = await databaseWithUrls(page, baseURL);

    const iconOf = (rowId: string) =>
      page.getByTestId(`database-row-${rowId}`).locator('td').first().locator('[data-icon]');
    await expect(iconOf(withIconId)).toHaveText('🚀');
    // A row without an icon of its own draws none, not the default page icon.
    await expect(iconOf(plainId)).toHaveCount(0);

    await page.getByTestId('view-options').click();
    await page.getByTestId('show-row-icons').click();
    await expect(iconOf(withIconId)).toHaveCount(0);

    const response = await page.request.get(`/api/documents/${databaseId}/views`);
    const { views } = (await response.json()) as { views: { config: { showRowIcons: boolean } }[] };
    expect(views[0]?.config.showRowIcons).toBe(false);

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });
});
