import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials, waitForCollaboration } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * "Seite verschieben …" in the page's own menu (issue #337).
 *
 * The promise is the one a person notices when it breaks: the target is
 * found by typing, the page lands under it, and it stays open and writable
 * where it was, with the path above it already saying where it now lives.
 */
test.describe('moving the open page from its menu', () => {
  test.use({ storageState: storageStatePath('johanna') });

  test.beforeAll(() => {
    requireSeedCredentials();
  });

  test('finds the target by search and keeps the page open', async ({ page }) => {
    const marker = Date.now().toString(36);
    const parentTitle = `Ziel-${marker}`;
    const movingTitle = `Wandert-${marker}`;

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const parentId = await createPage(page, parentTitle);
    const movingId = await createPage(page, movingTitle);

    await page.getByTestId('document-actions').click();
    await page.getByTestId('open-move-page').click();

    const search = page.getByRole('combobox');
    await expect(search).toBeFocused();
    await search.fill(parentTitle);
    const option = page.getByRole('option', { name: new RegExp(parentTitle) });
    await expect(option).toHaveCount(1);
    // The page itself is never a place to move it to.
    await search.fill(movingTitle);
    await expect(page.getByRole('option', { name: new RegExp(movingTitle) })).toHaveCount(0);
    await search.fill(parentTitle);
    await option.click();

    // Still the same page, now with its new parent in the path.
    await expect(page).toHaveURL(new RegExp(`/seite/${movingId}`));
    // The breadcrumb's link, not the sidebar's (whose links carry a test id).
    await expect(
      page.locator(`nav a[href$="/seite/${parentId}"]:not([data-testid])`),
    ).toContainText(parentTitle);

    // Still writable: the editor takes text straight away.
    await waitForCollaboration(page);
    const editor = page.locator('.ProseMirror').first();
    await editor.click();
    await page.keyboard.type('noch da');
    await expect(editor).toContainText('noch da');

    // The server agrees on the new place.
    const detail = await page.request.get(`/api/documents/${movingId}`);
    expect(((await detail.json()) as { parentId: string | null }).parentId).toBe(parentId);

    // Tidy up: the parent takes the moved page along into the trash.
    const trashed = await page.request.post(`/api/documents/${parentId}/archive`);
    expect(trashed.ok(), await trashed.text()).toBe(true);
  });
});
