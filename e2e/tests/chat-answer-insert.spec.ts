import { expect, type Page, test } from '@playwright/test';

import { AI_RUN_FINISH_TIMEOUT_MS, AI_TEST_TIMEOUT_MS } from '../support/ai-run';
import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #308: an AI answer goes into the page beside the chat as content, at
 * the reader's cursor, and Strg+Z takes it back; with no page open it becomes
 * a new page. One real provider call each: an answer is only ever written by
 * a run. Pages and conversations are removed again however the test ended.
 */

const conversations: string[] = [];
const pages: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  const headers = { origin: baseURL as string };
  for (const id of conversations.splice(0)) {
    await request.delete(`/api/ai/conversations/${id}/permanent`, { headers });
  }
  for (const id of pages.splice(0)) {
    await request.post(`/api/documents/${id}/archive`, { headers });
  }
});

function rememberConversation(page: Page): void {
  page.on('response', (response) => {
    if (
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/ai/conversations' &&
      response.ok()
    ) {
      void response
        .json()
        .then((body: { conversation: { id: string } }) => conversations.push(body.conversation.id));
    }
  });
}

function question(marker: string): string {
  return (
    `Antworte ausschließlich mit diesem Markdown, ohne weitere Worte:\n\n` +
    `## Ergebnis ${marker}\n\n- eins\n- zwei`
  );
}

/** Waits for the finished answer naming `marker` and clicks its plus. */
async function insertAnswer(page: Page, marker: string): Promise<void> {
  const answer = page
    .getByTestId('ai-answer')
    .filter({ hasText: `Ergebnis ${marker}` })
    .last();
  await expect(answer).toBeVisible({ timeout: AI_RUN_FINISH_TIMEOUT_MS });
  // The button appears only once the answer is finished.
  await expect(page.getByTestId('ai-run-activity')).toHaveCount(0, {
    timeout: AI_RUN_FINISH_TIMEOUT_MS,
  });
  await answer.hover();
  const button = page.getByTestId('chat-insert-answer').last();
  await button.click();
}

test('inserts an answer at the cursor of the open page, and Strg+Z takes it back', async ({
  page,
}) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS);
  rememberConversation(page);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });

  const marker = Date.now().toString(36);
  pages.push(await createPage(page, `Einfügen ${marker}`));
  const surface = page.getByTestId('editor-surface');
  await surface.click();
  await page.keyboard.type('Oben');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Unten');
  // The cursor goes back into the first paragraph: the answer belongs under it.
  await surface.getByText('Oben', { exact: true }).click();

  await page.getByTestId('context-tab-ai').click();
  await page.getByTestId('ai-input').fill(question(marker));
  await page.getByTestId('ai-send').click();
  await insertAnswer(page, marker);

  const heading = surface.locator('h2', { hasText: `Ergebnis ${marker}` });
  await expect(heading).toBeVisible();
  // Real content, not Markdown text: a heading and a list, between the two lines.
  await expect(surface.locator('li', { hasText: 'zwei' })).toBeVisible();
  await expect(surface).not.toContainText('## ');
  const order = await surface.locator(':scope > *').allInnerTexts();
  // A heading's text carries its decorations too, so blocks are found by containment.
  const at = (words: string): number => order.findIndex((text) => text.includes(words));
  expect(at('Oben')).toBeGreaterThanOrEqual(0);
  expect(at('Oben')).toBeLessThan(at(`Ergebnis ${marker}`));
  expect(at(`Ergebnis ${marker}`)).toBeLessThan(at('Unten'));

  // Undo like any other edit.
  await surface.getByText('Unten', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(heading).toHaveCount(0);
  await expect(surface).toContainText('Oben');
  await expect(surface).toContainText('Unten');
});

test('makes a new page from an answer in a chat without a page', async ({ page }) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS);
  rememberConversation(page);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });

  const marker = Date.now().toString(36);
  const field = page.getByTestId('chat-start-input');
  await expect(field).toBeVisible({ timeout: 30_000 });
  await field.fill(question(marker));
  await field.press('Enter');
  await insertAnswer(page, marker);

  const created = page.getByTestId('chat-insert-created');
  await expect(created).toBeVisible({ timeout: 30_000 });
  // The answer's heading names the page.
  const link = created.getByRole('link', { name: `Ergebnis ${marker}` });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  const documentId = href?.split('/seite/')[1] ?? '';
  expect(documentId).not.toBe('');
  pages.push(documentId);

  await link.click();
  await page.waitForURL(new RegExp(`/seite/${documentId}`));
  await expect(page.getByTestId('document-title')).toHaveValue(`Ergebnis ${marker}`);
  await expect(page.getByTestId('editor-surface').locator('li', { hasText: 'zwei' })).toBeVisible({
    timeout: 30_000,
  });
});
