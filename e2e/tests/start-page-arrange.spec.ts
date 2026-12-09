import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * Arranging the start page (issue #375): moving a block from the keyboard,
 * resizing and hiding one, the page's width, and going back to the default.
 * The arrangement belongs to the account, so it is put back however the
 * test ended.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

test.afterEach(async ({ request, baseURL }) => {
  await request.patch('/api/me/preferences', {
    headers: { origin: baseURL as string },
    data: { overviewLayout: null },
  });
});

async function workspaceHome(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
}

async function storedLayout(page: Page) {
  const response = await page.request.get('/api/me/preferences');
  expect(response.ok()).toBe(true);
  return (
    (await response.json()) as {
      overviewLayout: {
        width: string;
        blocks: { block: string; size: string; hidden: boolean }[];
      };
    }
  ).overviewLayout;
}

test('arranges the start page and goes back to the default', async ({ page, baseURL }) => {
  await page.request.patch('/api/me/preferences', {
    headers: { origin: baseURL as string },
    data: { overviewLayout: null },
  });
  await workspaceHome(page);
  await page.getByTestId('overview-arrange').click();
  await expect(page.getByTestId('overview-arrange-bar')).toBeVisible();

  // The keyboard alternative to dragging: "Bereiche" one step to the front.
  const earlier = page.getByTestId('overview-block-sections-earlier');
  await earlier.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await storedLayout(page)).blocks.map((entry) => entry.block).at(-2))
    .toBe('sections');

  await page.getByTestId('overview-block-recent-size-full').click();
  await page.getByTestId('overview-block-databases-hide').click();
  await page.getByTestId('overview-width-wide').click();
  await expect
    .poll(async () => {
      const layout = await storedLayout(page);
      return [
        layout.width,
        layout.blocks.find((entry) => entry.block === 'recent')?.size,
        layout.blocks.find((entry) => entry.block === 'databases')?.hidden,
      ];
    })
    .toEqual(['wide', 'full', true]);

  await page.getByTestId('overview-arrange-done').click();
  await expect(page.getByTestId('overview-arrange-bar')).toBeHidden();
  await expect(page.getByTestId('overview-block-databases')).toHaveCount(0);
  await expect(page.getByTestId('overview-block-recent')).toHaveAttribute('data-size', 'full');

  await page.getByTestId('overview-arrange').click();
  await page.getByTestId('overview-arrange-reset').click();
  await expect.poll(async () => (await storedLayout(page)).width).toBe('narrow');
  await expect(page.getByTestId('overview-block-recent')).toHaveAttribute('data-size', 'large');
  await expect(page.getByTestId('overview-arrange-reset')).toBeDisabled();
});

test('stays one column on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await workspaceHome(page);
  const recent = page.getByTestId('overview-block-recent');
  await expect(recent).toBeVisible();
  const box = await recent.boundingBox();
  const blocks = await page.getByTestId('overview-blocks').boundingBox();
  expect(box?.width).toBeCloseTo(blocks?.width ?? 0, 0);
});
