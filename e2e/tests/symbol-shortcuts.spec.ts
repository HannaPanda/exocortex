import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * Issue #380: `(/)` and the other short codes become symbols as the bracket
 * closes, Strg + Z right after brings the brackets back, and the switch in
 * the editor settings turns it off. Which codes exist and where they are left
 * alone is unit-tested (`symbol-shortcuts.test.ts`); what only a browser
 * proves is the real keys against the collaborative history. Every page is
 * deleted and the setting put back afterwards.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  await request.patch('/api/me/preferences', {
    data: { symbolShortcuts: true },
    headers: { origin: baseURL as string },
  });
  for (const id of created.splice(0)) {
    await request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

async function openEditor(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  created.push(await createPage(page, `Kurzzeichen ${Date.now().toString(36)}`));
  await expect(page.getByTestId('editor-surface')).toBeVisible();
  await page.getByTestId('editor-surface').click();
}

function firstParagraph(page: Page) {
  return page.locator('.exocortex-editor p').first();
}

test('a typed code becomes its symbol and Strg + Z brings the brackets back', async ({ page }) => {
  await openEditor(page);
  await page.keyboard.type('Erledigt (/)');
  await expect(firstParagraph(page)).toHaveText('Erledigt ✅');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(firstParagraph(page)).toHaveText('Erledigt (/)');
  // The caret stands behind the bracket, and the next code is replaced again.
  await page.keyboard.type(' und f(x) offen (x)');
  await expect(firstParagraph(page)).toHaveText('Erledigt (/) und f(x) offen ❌');
});

test('the switch in the editor settings leaves the codes as typed', async ({ page }) => {
  await page.goto('/arbeitsbereich?einstellungen=editor');
  const setting = page.getByTestId('symbol-shortcuts-setting');
  await expect(setting).toBeChecked();
  await expect(page.getByTestId('symbol-shortcuts-list')).toContainText('(/) ✅');
  await setting.click();
  await expect
    .poll(async () => (await page.request.get('/api/me/preferences')).json())
    .toMatchObject({ symbolShortcuts: false });

  await openEditor(page);
  await page.keyboard.type('Punkt (i) bleibt');
  await expect(firstParagraph(page)).toHaveText('Punkt (i) bleibt');
});
