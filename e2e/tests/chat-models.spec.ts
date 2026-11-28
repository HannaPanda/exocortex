import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface Registry {
  models: { slug: string }[];
  defaultModelSlug: string | null;
}

/**
 * Which models the chat's model menu offers (issue #271): ticked in the
 * settings dialog, kept on the account, and the menu lists only those, the
 * default and the model in use, with "Alle Modelle anzeigen" for the rest.
 */
test.describe('Modelle im Auswahlmenü des KI-Chats', () => {
  test.afterEach(async ({ page, baseURL }) => {
    await page.request.patch('/api/me/preferences', {
      data: { chatModels: [] },
      headers: { origin: baseURL as string },
    });
  });

  test('the menu lists the chosen models and grows to all on request', async ({ page }) => {
    const registry = (await (await page.request.get('/api/ai/models')).json()) as Registry;
    const others = registry.models
      .map((model) => model.slug)
      .filter((slug) => slug !== registry.defaultModelSlug);
    test.skip(others.length < 2, 'needs two models beside the default');
    const [chosen, hidden] = others as [string, string];

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Modellmenü ${Date.now().toString(36)}`);
    const pagePath = new URL(page.url()).pathname;

    // Ticking a model in the settings saves it on the account at once.
    await page.goto(`${pagePath}?einstellungen=chat`);
    const dialog = page.getByTestId('settings-dialog');
    const option = dialog.locator(`[data-testid="chat-model-option"][data-slug="${chosen}"]`);
    await expect(option).toBeVisible({ timeout: 30_000 });
    await option.click();
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/me/preferences');
        return ((await response.json()) as { chatModels: string[] }).chatModels;
      })
      .toEqual([chosen]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The menu: the chosen one and the default, nothing else.
    await page.getByTestId('context-tab-ai').click();
    await page.getByTestId('ai-model-picker').click();
    const listed = page.getByTestId('ai-model-option');
    const optionFor = (slug: string) =>
      page.locator(`[data-testid="ai-model-option"][data-slug="${slug}"]`);
    await expect(optionFor(chosen)).toBeVisible();
    await expect(optionFor(hidden)).toHaveCount(0);
    const expected = registry.defaultModelSlug === null ? 1 : 2;
    await expect(listed).toHaveCount(expected);

    // "Alle Modelle anzeigen" keeps the menu open and lists everything.
    await page.getByTestId('ai-model-show-all').click();
    await expect(listed).toHaveCount(registry.models.length);
    const hiddenOption = optionFor(hidden);
    await expect(hiddenOption).toBeVisible();

    // A model chosen from the whole list stays in the menu while it is in use.
    await hiddenOption.click();
    // Base UI keeps a closed list mounted, so closed is "no longer visible".
    await expect(page.getByRole('listbox')).toBeHidden();
    await page.getByTestId('ai-model-picker').click();
    await expect(hiddenOption).toBeVisible();
    await expect(listed).toHaveCount(expected + 1);

    // The last entry leads to the boxes.
    await page.getByTestId('ai-model-edit-menu').click();
    await expect(page).toHaveURL(/\?einstellungen=chat$/);
    await expect(dialog.getByTestId('chat-models-summary')).toBeVisible();

    // Clearing the choice shows every model again.
    await dialog.getByTestId('chat-models-reset').click();
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/me/preferences');
        return ((await response.json()) as { chatModels: string[] }).chatModels;
      })
      .toEqual([]);
  });

  test('a model the registry does not offer is refused by name', async ({ page, baseURL }) => {
    const response = await page.request.patch('/api/me/preferences', {
      data: { chatModels: ['nobody/no-such-model'] },
      headers: { origin: baseURL as string },
    });
    expect(response.status()).toBe(400);
    expect(await response.text()).toContain('nobody/no-such-model');
  });
});
