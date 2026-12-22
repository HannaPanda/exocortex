import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * The trash for files (issue #413): the block menu puts a file in, the trash
 * sheet brings it back to its page or deletes it for good.
 */
test('a file goes into the trash, comes back to its page, and goes for good', async ({ page }) => {
  test.setTimeout(120_000);
  const name = `bericht-${Date.now().toString(36)}.txt`;
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await createPage(page, `Dateipapierkorb ${Date.now().toString(36)}`);
  const surface = page.getByTestId('editor-surface');
  await surface.click();
  await page.keyboard.type('Oben');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/datei');
  await page.getByTestId('slash-option-file').click();
  await page.setInputFiles('[data-testid="block-file-input"]', {
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from('Ein kurzer Bericht.\n', 'utf8'),
  });
  const block = surface.locator(`[data-type="file-attachment"], [data-file], a`, { hasText: name });
  await expect(block.first()).toBeVisible({ timeout: 30_000 });

  const trashFile = async (): Promise<void> => {
    const box = await block.first().boundingBox();
    if (box === null) throw new Error('the file block has no layout');
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 6 });
    await page.getByTestId('block-handle').click();
    await page.getByTestId('block-trash-file').click();
    await expect(page.getByTestId('file-trash')).toContainText(name);
    await page.getByTestId('file-trash-confirm').click();
    await expect(page.getByTestId('file-trash')).toBeHidden();
    await expect(block).toHaveCount(0);
  };

  await trashFile();
  await page.getByTestId('toggle-trash').click();
  const entry = page.getByTestId('trash-file').filter({ hasText: name });
  await expect(entry).toBeVisible();
  await entry.getByRole('button', { name: /wiederherstellen/ }).click();
  await expect(page.getByTestId('trash-files').getByRole('status')).toContainText(name);
  await expect(entry).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(block.first()).toBeVisible({ timeout: 30_000 });

  await trashFile();
  await page.getByTestId('toggle-trash').click();
  await entry.getByRole('button', { name: /endgültig löschen/ }).click();
  await page.getByTestId('destructive-confirm-button').click();
  await expect(entry).toHaveCount(0, { timeout: 30_000 });
});
