import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * The navigation and the context panel belong to the tab (issue #361).
 *
 * Two tabs of one browser share `localStorage` and nothing else. Closing a
 * panel in one tab used to close it in every other open tab as well, through
 * the `storage` event. Now each tab keeps its own layout, and a tab opened
 * later starts from the last choice.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await expect(page.getByTestId('toggle-sidebar')).toBeVisible({ timeout: 30_000 });
}

async function expectOpen(page: Page, sidebar: boolean, context: boolean): Promise<void> {
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-pressed', String(sidebar));
  await expect(page.getByTestId('toggle-context')).toHaveAttribute('aria-pressed', String(context));
}

async function setOpen(page: Page, sidebar: boolean, context: boolean): Promise<void> {
  for (const [id, open] of [
    ['toggle-sidebar', sidebar],
    ['toggle-context', context],
  ] as const) {
    const toggle = page.getByTestId(id);
    if ((await toggle.getAttribute('aria-pressed')) !== String(open)) await toggle.click();
  }
  await expectOpen(page, sidebar, context);
}

test('folds a panel in one tab only, and a new tab starts from the last choice', async ({
  page,
}) => {
  await openWorkspace(page);
  await setOpen(page, true, true);

  const other = await page.context().newPage();
  await openWorkspace(other);
  await expectOpen(other, true, true);

  // Folding both in the second tab leaves the first one as it was ...
  await setOpen(other, false, false);
  await page.bringToFront();
  await expectOpen(page, true, true);
  // ... also after a reload there, which reads the tab's own layout.
  await page.reload();
  await expectOpen(page, true, true);

  // The width is part of the same entry and stays in its tab too.
  const panel = page.getByTestId('context-panel');
  const widthBefore = Math.round((await panel.boundingBox())?.width ?? 0);
  await other.bringToFront();
  await setOpen(other, false, true);
  const handle = other.getByTestId('context-panel-resize');
  const box = await handle.boundingBox();
  if (box === null) throw new Error('no resize handle');
  await other.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await other.mouse.down();
  await other.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2, { steps: 5 });
  await other.mouse.up();
  await page.bringToFront();
  expect(Math.round((await panel.boundingBox())?.width ?? 0)).toBe(widthBefore);

  // The second tab's choice is the latest, so a third tab starts from it.
  const third = await page.context().newPage();
  await openWorkspace(third);
  await expectOpen(third, false, true);

  await third.close();
  await other.close();
});
