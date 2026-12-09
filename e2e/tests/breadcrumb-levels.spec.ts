import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * The path above a page opens the level behind each of its separators
 * (issue #373): the name still goes to the page, the arrow after it lists the
 * pages under it with the one on the path marked, by mouse and by keyboard,
 * and a crowded level is searched instead of scrolled.
 */
test.describe('the path opens its levels', () => {
  test.use({ storageState: storageStatePath('johanna') });

  test.beforeAll(() => {
    requireSeedCredentials();
  });

  async function create(
    page: Page,
    workspaceId: string,
    title: string,
    parentId: string | null,
  ): Promise<string> {
    const created = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
      data: { title, type: 'PAGE', parentId },
    });
    expect(created.ok(), await created.text()).toBe(true);
    return ((await created.json()) as { id: string }).id;
  }

  async function startIn(page: Page): Promise<string> {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    return workspaceIdFrom(page);
  }

  test('lists the pages beside a step and goes to the one chosen', async ({ page }) => {
    const marker = Date.now().toString(36);
    const workspaceId = await startIn(page);
    const parentTitle = `Ebene-${marker}`;
    const parentId = await create(page, workspaceId, parentTitle, null);
    const [first, second, third] = ['Erste', 'Zweite', 'Dritte'].map(
      (name) => `${name}-${marker}`,
    ) as [string, string, string];
    await create(page, workspaceId, first, parentId);
    const secondId = await create(page, workspaceId, second, parentId);
    const thirdId = await create(page, workspaceId, third, parentId);

    try {
      await page.goto(`/arbeitsbereich/${workspaceId}/seite/${secondId}`);
      const path = page.getByRole('navigation', { name: 'Pfad' });
      const trigger = path.getByRole('button', { name: `Seiten unter „${parentTitle}“` });
      await expect(trigger).toBeVisible({ timeout: 30_000 });

      await trigger.click();
      const menu = page.getByTestId('breadcrumb-level-menu');
      await expect(menu.getByTestId('breadcrumb-level-option')).toHaveText([
        first,
        `${second}aktuell`,
        third,
      ]);
      await expect(menu.getByRole('menuitem', { name: second })).toHaveAttribute(
        'aria-current',
        'true',
      );
      // No search field on a short level: the menu's own typeahead is enough.
      await expect(page.getByTestId('breadcrumb-level-search')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      // The keyboard alone: focus the arrow, open it, walk down, choose.
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      const target = menu.getByRole('menuitem', { name: third });
      for (let step = 0; step < 4; step += 1) {
        if ((await target.getAttribute('data-highlighted')) !== null) break;
        await page.keyboard.press('ArrowDown');
      }
      await expect(target).toHaveAttribute('data-highlighted', '');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/seite/${thirdId}`));

      // The name itself still leads to its page.
      await path.getByRole('link', { name: parentTitle }).click();
      await expect(page).toHaveURL(new RegExp(`/seite/${parentId}`));
    } finally {
      const trashed = await page.request.post(`/api/documents/${parentId}/archive`);
      expect(trashed.ok(), await trashed.text()).toBe(true);
    }
  });

  test('searches a crowded level', async ({ page }) => {
    const marker = Date.now().toString(36);
    const workspaceId = await startIn(page);
    const parentTitle = `Viele-${marker}`;
    const parentId = await create(page, workspaceId, parentTitle, null);
    const ids: string[] = [];
    for (let index = 1; index <= 14; index += 1) {
      ids.push(await create(page, workspaceId, `Kind ${String(index).padStart(2, '0')}`, parentId));
    }

    try {
      await page.goto(`/arbeitsbereich/${workspaceId}/seite/${ids[0] ?? ''}`);
      const trigger = page
        .getByRole('navigation', { name: 'Pfad' })
        .getByRole('button', { name: `Seiten unter „${parentTitle}“` });
      await expect(trigger).toBeVisible({ timeout: 30_000 });
      await trigger.click();

      const search = page.getByTestId('breadcrumb-level-search');
      await expect(search).toBeVisible();
      await expect(page.getByTestId('breadcrumb-level-option')).toHaveCount(14);
      await search.fill('Kind 12');
      await expect(page.getByTestId('breadcrumb-level-option')).toHaveText(['Kind 12']);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/seite/${ids[11] ?? ''}`));
    } finally {
      const trashed = await page.request.post(`/api/documents/${parentId}/archive`);
      expect(trashed.ok(), await trashed.text()).toBe(true);
    }
  });
});
