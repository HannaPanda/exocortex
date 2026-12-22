import { expect, type Page, test } from '@playwright/test';

import { createDatabase, createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Three things a person asked for on one evening: choosing several options
 * without reopening the menu (issue #454), finding a database, a row and an
 * exact title among the places to move a page to (#455), and the page
 * properties of a row open in the side panel (#456).
 */
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
}

async function post<T>(
  page: Page,
  baseURL: string | undefined,
  path: string,
  data: object,
): Promise<T> {
  const response = await page.request.post(path, { headers: { origin: baseURL ?? '' }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

async function trash(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    const response = await page.request.post(`/api/documents/${id}/archive`);
    expect(response.ok(), await response.text()).toBe(true);
  }
}

test('several options go in at once, and the open row has its page properties', async ({
  page,
  baseURL,
}) => {
  await openWorkspace(page);
  const databaseId = await createDatabase(page, `Mehrfach ${Date.now().toString(36)}`);
  const property = await post<{ id: string; options: { id: string; label: string }[] }>(
    page,
    baseURL,
    `/api/documents/${databaseId}/properties`,
    {
      type: 'MULTI_SELECT',
      name: 'Themen',
      options: ['Rot', 'Grün', 'Blau'].map((label) => ({ label, color: 'gray' })),
    },
  );
  await post(page, baseURL, `/api/documents/${databaseId}/rows`, { title: 'Eine Zeile' });
  await page.reload();

  const cell = page.getByTestId(`multi-select-cell-${property.id}`);
  const menu = page.getByTestId('multi-select-menu');
  const option = (name: string) => menu.getByRole('button', { name, exact: true });
  await cell.click();
  await option('Rot').click();
  await option('Blau').click();
  await option('Grün').click();
  await option('Rot').click();
  await expect(menu).toBeVisible();
  await expect(option('Blau')).toHaveAttribute('aria-pressed', 'true');
  await expect(option('Rot')).toHaveAttribute('aria-pressed', 'false');
  const saved = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().includes('/values'),
  );
  await menu.getByTestId('multi-select-done').click();
  await expect(menu).toHaveCount(0);
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(cell.locator('[data-slot="badge"]')).toHaveText(['Blau', 'Grün'], {
    timeout: 15_000,
  });

  await page.getByTestId('open-row-peek').first().click();
  const peek = page.getByTestId('row-peek');
  await expect(peek.getByTestId('document-title')).toHaveValue('Eine Zeile', { timeout: 15_000 });
  await peek.getByTestId('row-peek-actions').click();
  await page.getByTestId('row-peek-properties').click();
  const dialog = page.getByRole('dialog', { name: 'Seiteneigenschaften' });
  // The row's own title, not the database's behind it.
  await expect(dialog.locator('#page-title')).toHaveValue('Eine Zeile');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(peek).toBeVisible();

  await trash(page, [databaseId]);
});

test('a page finds an exact title first, a row by its name, and a database', async ({
  page,
  baseURL,
}) => {
  await openWorkspace(page);
  const marker = Date.now().toString(36);
  const databaseId = await createDatabase(page, `Sammlung ${marker}`);
  const row = await post<{ document: { id: string } }>(
    page,
    baseURL,
    `/api/documents/${databaseId}/rows`,
    { title: `Einzelzeile ${marker}` },
  );
  const longer = await createPage(page, `Neue Ablage ${marker}`);
  const exact = await createPage(page, `Ablage ${marker}`);
  const moving = await createPage(page, `Umzug ${marker}`);

  await page.getByTestId('document-actions').click();
  await page.getByTestId('open-move-page').click();
  const search = page.getByRole('combobox');
  const options = page.getByRole('option');

  await search.fill(`ablage ${marker}`);
  await expect(options).toHaveCount(2);
  await expect(options.first()).toContainText(`Ablage ${marker}`);
  await expect(options.first()).not.toContainText('Neue');

  // A row without pages of its own is in no tree; only the search knows it,
  // once the row has been indexed.
  await expect(async () => {
    await search.fill('');
    await search.fill(`einzelzeile ${marker}`);
    await expect(options.filter({ hasText: `Zeile in Sammlung ${marker}` })).toHaveCount(1, {
      timeout: 8_000,
    });
  }).toPass({ timeout: 60_000 });

  await search.fill(`sammlung ${marker}`);
  await options.filter({ hasText: 'Datenbank' }).first().click();
  const question = page.getByTestId('guarded-move-dialog');
  await expect(question).toContainText('wird eine Zeile der Datenbank');
  await question.getByRole('button', { name: 'Als Zeile verschieben' }).click();
  await expect(question).toHaveCount(0);
  await expect(async () => {
    const detail = await page.request.get(`/api/documents/${moving}`);
    expect(((await detail.json()) as { parentId: string | null }).parentId).toBe(databaseId);
  }).toPass({ timeout: 15_000 });

  expect(row.document.id).toBeTruthy();
  await trash(page, [databaseId, longer, exact]);
});
