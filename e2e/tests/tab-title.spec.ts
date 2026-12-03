import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * The browser tab is named after the open page (issue #343).
 *
 * What a person notices: the tab says the page's name, a rename made
 * somewhere else (here: straight through the API, as an agent would) renames
 * the tab without a reload, and a page this reader cannot open names nothing.
 */
test.describe('the tab title', () => {
  test.use({ storageState: storageStatePath('johanna') });

  test.beforeAll(() => {
    requireSeedCredentials();
  });

  test('follows the open page and its renames', async ({ page }) => {
    const marker = Date.now().toString(36);
    const title = `Tabname-${marker}`;
    const renamed = `Umbenannt-${marker}`;

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, title);
    await expect(page).toHaveTitle(`${title} · eXocortex`);

    // A rename that does not come from this tab's title field.
    const patched = await page.request.patch(`/api/documents/${documentId}`, {
      data: { title: renamed },
    });
    expect(patched.ok(), await patched.text()).toBe(true);
    await expect(page).toHaveTitle(`${renamed} · eXocortex`);

    // Moving between pages inside the app renames the tab each time, in both
    // directions, and the route's own title never wins over the name.
    const other = `Nachbar-${marker}`;
    const otherId = await createPage(page, other);
    await expect(page).toHaveTitle(`${other} · eXocortex`);
    await page.getByTestId('page-tree').getByText(renamed, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/seite/${documentId}`));
    await expect(page).toHaveTitle(`${renamed} · eXocortex`);
    await page.getByTestId('page-tree').getByText(other, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/seite/${otherId}`));
    await expect(page).toHaveTitle(`${other} · eXocortex`);
    // Held a moment, so a late route title would have had time to land.
    await page.waitForTimeout(1500);
    await expect(page).toHaveTitle(`${other} · eXocortex`);

    // A page that cannot be read says only what kind of screen this is.
    const workspacePath = new URL(page.url()).pathname.split('/seite/')[0] ?? '';
    await page.goto(`${workspacePath}/seite/doesnotexist${marker}`);
    await expect(page).toHaveTitle('Seite · eXocortex');

    for (const id of [documentId, otherId]) {
      const trashed = await page.request.post(`/api/documents/${id}/archive`);
      expect(trashed.ok(), await trashed.text()).toBe(true);
    }
  });
});
