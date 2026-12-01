import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #309: a page marked as a favourite from its menu appears at the top
 * of the navigation, the order is changed there, and removing the last one
 * takes the section away again. The read-side filtering (withdrawn grants,
 * the trash) is proven against the database in `favorites.integration.test.ts`.
 */
test('favourites are marked from the page menu and kept at the top of the navigation', async ({
  page,
}) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });

  const marker = Date.now().toString(36);
  const firstId = await createPage(page, `Favorit eins ${marker}`);
  await page.getByTestId('document-actions').click();
  await page.getByTestId('toggle-favorite').click();
  const nav = page.getByTestId('favorites-nav');
  await expect(nav.getByTestId(`favorite-${firstId}`)).toBeVisible();

  const secondId = await createPage(page, `Favorit zwei ${marker}`);
  await page.getByTestId('document-actions').click();
  await page.getByTestId('toggle-favorite').click();
  await expect(nav.getByTestId(`favorite-${secondId}`)).toBeVisible();

  const order = async (): Promise<string[]> =>
    nav
      .locator('li[data-testid^="favorite-"]')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-testid') ?? ''));
  const ours = async (): Promise<string[]> =>
    (await order()).filter((id) => id === `favorite-${firstId}` || id === `favorite-${secondId}`);
  expect(await ours()).toEqual([`favorite-${firstId}`, `favorite-${secondId}`]);

  await nav.getByTestId(`favorite-${secondId}`).hover();
  await nav.getByTestId(`favorite-up-${secondId}`).click();
  await expect.poll(ours).toEqual([`favorite-${secondId}`, `favorite-${firstId}`]);

  // The menu now offers the opposite, and removing works from there too.
  await page.getByTestId('document-actions').click();
  await expect(page.getByTestId('toggle-favorite')).toContainText('Aus Favoriten entfernen');
  await page.getByTestId('toggle-favorite').click();
  await expect(nav.getByTestId(`favorite-${secondId}`)).toHaveCount(0);

  await nav.getByTestId(`favorite-${firstId}`).hover();
  await nav.getByTestId(`favorite-remove-${firstId}`).click();
  await expect(page.getByTestId(`favorite-${firstId}`)).toHaveCount(0);
});
