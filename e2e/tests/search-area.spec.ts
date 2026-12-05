import { expect, test } from '@playwright/test';

import {
  createPage,
  requireSeedCredentials,
  waitForMaterialization,
  workspaceIdFrom,
} from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Issue #298: the big search behind `Strg+K`.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

test.describe('search area', () => {
  test('carries the words over from the palette and searches titles alone', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const marker = `titelsuche${Date.now().toString(36)}`;
    await createPage(page, `Liste ${marker}`);
    // The marker only in the body: a title-only search must not find it.
    await createPage(page, `Nebenseite ${Date.now().toString(36)}`);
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
  });

  test('keeps the words and marks the hit opened last on the way back', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const marker = `zurueck${Date.now().toString(36)}`;
    const documentId = await createPage(page, `Ziel ${marker}`);

    await page.goto(`/arbeitsbereich/${workspaceIdFrom(page)}/suche`);
    await page.getByTestId('saved-query-text').fill(marker);
    await page.getByTestId('saved-query-text-mode').click();
    await page.getByRole('option', { name: 'nur im Titel' }).click();
    // The words travel into the address, so the history entry names them.
    await expect(page).toHaveURL(new RegExp(`\\?q=${marker}$`));

    await page.getByTestId(`saved-query-hit-${documentId}`).click();
    await page.waitForURL(new RegExp(`/seite/${documentId}$`));
    await page.goBack();

    await expect(page.getByTestId('saved-query-text')).toHaveValue(marker);
    await expect(page.getByTestId('saved-query-text-mode')).toContainText('nur im Titel');
    const hit = page.getByTestId(`saved-query-hit-${documentId}`);
    await expect(hit).toHaveAttribute('data-last-opened', 'true');
    await expect(hit).toContainText('zuletzt geöffnet');
  });

  test('switches between pages and chats with the same words', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const marker = `umschalter${Date.now().toString(36)}`;

    await page.goto(`/arbeitsbereich/${workspaceId}/suche`);
    await page.getByTestId('saved-query-text').fill(marker);
    await page.getByTestId('search-scope-chats').click();
    await page.waitForURL(new RegExp(`/chats\\?q=${marker}$`));
    await expect(page.getByTestId('chat-search')).toHaveValue(marker);

    await page.getByTestId('search-scope-pages').click();
    await page.waitForURL(new RegExp(`/suche\\?q=${marker}$`));
    await expect(page.getByTestId('saved-query-text')).toHaveValue(marker);
  });

  test('previews the whole page beside the list, and hides it on request', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const marker = `vorschau${Date.now().toString(36)}`;
    const documentId = await createPage(page, `Vorschau ${marker}`);
    await page.getByTestId('editor-surface').click();
    await page.keyboard.type('Der ganze Text steht in der Vorschau.');
    await waitForMaterialization(page, documentId, 'Der ganze Text steht in der Vorschau.');

    await page.goto(`/arbeitsbereich/${workspaceIdFrom(page)}/suche?q=${marker}`);
    await page.getByTestId('saved-query-text-mode').click();
    await page.getByRole('option', { name: 'nur im Titel' }).click();
    await page.getByTestId(`saved-query-hit-${documentId}`).hover();

    const preview = page.getByTestId('search-preview');
    await expect(preview).toContainText('Der ganze Text steht in der Vorschau.');
    await expect(page.getByTestId('search-preview-open')).toHaveAttribute(
      'href',
      new RegExp(`/seite/${documentId}$`),
    );

    await page.getByTestId('search-preview-switch').click();
    await expect(preview).toHaveCount(0);
    await page.getByTestId('search-preview-switch').click();
    await expect(preview).toBeVisible();
  });
});

// Issue #298, the last stage: the short AI answer is off until switched on.
// The route is answered here, so the test pays for no model call and does not
// depend on what a model says; the real answer was verified live by hand.
test.describe('search area short answer', () => {
  test('stays off by default, then answers once with numbered sources', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await page.evaluate(() => localStorage.removeItem('exocortex.search.aiAnswer'));
    const workspaceId = workspaceIdFrom(page);
    const marker = `kurzantwort${Date.now().toString(36)}`;
    const documentId = await createPage(page, `Quelle ${marker}`);

    let asked = 0;
    await page.route('**/search/answer', async (route) => {
      asked += 1;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          workspaceId,
          query: marker,
          answer: {
            outcome: 'answered',
            text: `Die Antwort steht auf der Quelle [1].`,
            sources: [{ number: 1, documentId, title: `Quelle ${marker}` }],
          },
        }),
      });
    });

    await page.goto(`/arbeitsbereich/${workspaceId}/suche?q=${marker}`);
    const answerSwitch = page.getByTestId('search-answer-switch');
    await expect(answerSwitch).not.toBeChecked();
    await expect(page.getByTestId('saved-query-results')).toContainText(`Quelle ${marker}`, {
      timeout: 15_000,
    });
    expect(asked).toBe(0);

    await answerSwitch.click();
    await expect(page.getByTestId('search-answer-text')).toHaveText(
      'Die Antwort steht auf der Quelle [1].',
      { timeout: 10_000 },
    );
    await expect(page.getByTestId('search-answer')).toContainText(`[1] Quelle ${marker}`);
    await expect(page.getByTestId('search-answer-chat')).toBeEnabled();
    expect(asked).toBe(1);

    // The choice is the browser's, and it outlives a reload.
    await page.reload();
    await expect(page.getByTestId('search-answer-switch')).toBeChecked();
    await page.evaluate(() => localStorage.removeItem('exocortex.search.aiAnswer'));
  });
});
