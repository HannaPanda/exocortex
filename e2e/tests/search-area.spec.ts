import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Issue #298: the big search behind `Strg+K`.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** Puts the pages a test made into the trash, so a rerun starts clean. */
async function trash(page: Page, documentIds: readonly string[]): Promise<void> {
  for (const documentId of documentIds) {
    await page.request.post(`/api/documents/${documentId}/archive`);
  }
}

test.describe('search area', () => {
  test('carries the words over from the palette and searches titles alone', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const marker = `titelsuche${Date.now().toString(36)}`;
    const created: string[] = [];
    try {
      created.push(await createPage(page, `Liste ${marker}`));
      // The marker only in the body: a title-only search must not find it.
      created.push(await createPage(page, `Nebenseite ${Date.now().toString(36)}`));
      await page.getByTestId('editor-surface').click();
      await page.keyboard.type(`Hier steht ${marker} nur im Text.`);

      await page.getByTestId('open-search').click();
      await page.getByRole('combobox').fill(marker);
      const widen = page.getByTestId('search-open-area');
      await expect(widen).toHaveAttribute('href', new RegExp(`/suche\\?q=${marker}$`));
      await widen.click();

      await page.waitForURL(/\/suche\?q=/);
      await expect(page.getByTestId('saved-query-text')).toHaveValue(marker);

      await page.getByTestId('saved-query-text-mode').click();
      await page.getByRole('option', { name: 'nur im Titel' }).click();

      const results = page.getByTestId('saved-query-results');
      await expect(results).toContainText(`Liste ${marker}`, { timeout: 15_000 });
      await expect(results).not.toContainText('Nebenseite');
    } finally {
      await trash(page, created);
    }
  });
});
