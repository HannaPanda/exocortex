import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #294: the browser's spell check in the page's text, its title and the
 * AI chat's input, told whether to check and in which language, from the
 * reader's setting. The underlining itself is the browser's and cannot be
 * asserted; what can is that every field carries the attributes it reads.
 */

test.use({ storageState: storageStatePath('johanna'), viewport: { width: 1280, height: 900 } });

test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  await request.patch('/api/me/preferences', {
    data: { spellcheck: true, spellcheckLanguage: null },
    headers: { origin: baseURL as string },
  });
  for (const id of created.splice(0)) {
    await request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

async function openPage(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const made = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Rechtschreibung ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  created.push(id);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
}

test('checks in the interface language until the reader chooses another', async ({ page }) => {
  await openPage(page);
  const lang = await page.locator('html').getAttribute('lang');
  const surface = page.getByTestId('editor-surface');
  await expect(surface).toHaveAttribute('spellcheck', 'true');
  await expect(surface).toHaveAttribute('lang', lang ?? 'de');
  await expect(page.getByTestId('document-title')).toHaveAttribute('spellcheck', 'true');
  await page.getByTestId('context-tab-ai').click();
  await expect(page.getByTestId('ai-input')).toHaveAttribute('lang', lang ?? 'de');
});

test('takes the language and the switch from the editor settings', async ({ page }) => {
  await openPage(page);
  const pageUrl = page.url();
  await page.goto(`${pageUrl}?einstellungen=editor`);
  await page.getByTestId('spellcheck-language').click();
  await page.getByRole('option', { name: 'Deutsch (Schweiz)' }).click();
  await expect
    .poll(async () => (await page.request.get('/api/me/preferences')).json())
    .toMatchObject({ spellcheck: true, spellcheckLanguage: 'de-CH' });
  await page.getByTestId('spellcheck-setting').click();
  await expect
    .poll(async () => (await page.request.get('/api/me/preferences')).json())
    .toMatchObject({ spellcheck: false });
  await expect(page.getByTestId('spellcheck-language')).toBeDisabled();
  await page.keyboard.press('Escape');

  const surface = page.getByTestId('editor-surface');
  await expect(surface).toHaveAttribute('lang', 'de-CH');
  await expect(surface).toHaveAttribute('spellcheck', 'false');
  await expect(page.getByTestId('document-title')).toHaveAttribute('spellcheck', 'false');
  await expect(page.getByTestId('document-title')).toHaveAttribute('lang', 'de-CH');
});
