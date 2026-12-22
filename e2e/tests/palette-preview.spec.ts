import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * The page and the short AI answer inside `Strg + K` (issue #460). The answer
 * route is answered by the test, so nothing here calls a model.
 */
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** A page with text, straight through the import, so no editor has to open. */
async function importPage(page: Page, title: string, text: string): Promise<string> {
  const response = await page.request.post(
    `/api/workspaces/${workspaceIdFrom(page)}/import/markdown`,
    {
      headers: { origin: new URL(page.url()).origin },
      data: { title, markdown: text },
    },
  );
  expect(response.ok(), await response.text()).toBe(true);
  const { document } = (await response.json()) as { document: { id: string } };
  return document.id;
}

async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
}

async function openPalette(page: Page): Promise<void> {
  // One field on a desk, one button on a phone; only one of them is drawn.
  await page.locator('[data-testid^="open-search"]:visible').first().click();
  await expect(page.getByRole('listbox')).toBeVisible();
}

test('shows the marked page beside the list, and the answer above it on request', async ({
  page,
}) => {
  await openWorkspace(page);
  const marker = `vorschau${Date.now().toString(36)}`;
  const first = await importPage(page, `Eins ${marker}`, `Inhalt der ersten ${marker}`);
  await importPage(page, `Zwei ${marker}`, `Inhalt der zweiten ${marker}`);
  let asked = 0;
  await page.route('**/search/answer', async (route) => {
    asked += 1;
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        workspaceId: workspaceIdFrom(page),
        query: marker,
        answer: {
          outcome: 'answered',
          text: 'Steht auf der ersten Seite [1].',
          sources: [{ number: 1, documentId: first, title: `Eins ${marker}` }],
        },
      }),
    });
  });

  await openPalette(page);
  await page.keyboard.type(marker);
  const hits = page.getByRole('option', { name: new RegExp(`^(Eins|Zwei) ${marker}`, 'u') });
  await expect(hits).toHaveCount(2, { timeout: 30_000 });

  // The pane follows the marked row, and the field keeps the focus.
  const pane = page.getByTestId('command-palette-aside');
  const field = page.getByRole('combobox');
  for (const which of ['Eins', 'Zwei']) {
    const row = page.getByRole('option', { name: new RegExp(`^${which} ${marker}`, 'u') });
    await page.keyboard.press('Home');
    for (let step = 0; step < 25; step += 1) {
      if ((await row.getAttribute('aria-selected')) === 'true') break;
      await page.keyboard.press('ArrowDown');
    }
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(pane).toContainText(
      which === 'Eins' ? 'Inhalt der ersten' : 'Inhalt der zweiten',
      { timeout: 15_000 },
    );
  }
  await expect(field).toBeFocused();

  // Off until asked for, then above the rows, and the chat takes the focus.
  expect(asked).toBe(0);
  await page.getByTestId('palette-answer-switch').click();
  await expect(page.getByTestId('search-answer-text')).toHaveText(
    'Steht auf der ersten Seite [1].',
    { timeout: 10_000 },
  );
  await expect(hits).toHaveCount(2);
  await page.getByTestId('palette-answer-switch').click();

  // A link in the pane closes the palette, as a row does.
  await page.getByTestId('search-preview-open').click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByTestId('document-title')).toHaveValue(`Zwei ${marker}`, {
    timeout: 30_000,
  });
});

test('stays a list on a phone and does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page);
  await openPalette(page);
  await expect(page.getByTestId('palette-answer-switch')).toBeVisible();
  await expect(page.getByTestId('palette-preview-switch')).toHaveCount(0);
  await expect(page.getByTestId('command-palette-aside')).toBeHidden();
  const wide = await page
    .getByRole('dialog')
    .evaluate((dialog) => dialog.scrollWidth > dialog.clientWidth);
  expect(wide).toBe(false);
});
