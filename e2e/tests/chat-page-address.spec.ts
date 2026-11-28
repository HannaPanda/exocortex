import { expect, test } from '@playwright/test';

import { AI_RUN_FINISH_TIMEOUT_MS, AI_TEST_TIMEOUT_MS } from '../support/ai-run';
import {
  createPage,
  requireSeedCredentials,
  waitForMaterialization,
  workspaceIdFrom,
} from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #276, ADR-105: a page address pasted into the AI chat tells the run
 * which page is meant, and the run reads it. One real provider call: the
 * page's text is known only to the page, so an answer carrying it is the run
 * having read the page the address named, not the open one.
 */
test('the AI reads the page whose address is in the message', async ({ page }) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });

  const marker = Date.now().toString(36);
  const secret = `Mondfisch${marker}`;
  const targetId = await createPage(page, `Adressziel ${marker}`);
  await page.getByTestId('editor-surface').click();
  await page.keyboard.type(`Das Kennwort lautet ${secret}.`);
  await waitForMaterialization(page, targetId, secret);
  const address = `${new URL(page.url()).origin}/arbeitsbereich/${workspaceIdFrom(page)}/seite/${targetId}`;

  // Asked from another page, so the open page is not the answer.
  await createPage(page, `Adressquelle ${marker}`);
  await page.getByTestId('context-tab-ai').click();
  await page
    .getByTestId('ai-input')
    .fill(`Wie lautet das Kennwort auf ${address} ? Antworte nur mit dem Kennwort.`);
  await page.getByTestId('ai-send').click();

  const answers = page.getByTestId('ai-answer');
  await expect
    .poll(async () => (await answers.allInnerTexts()).join(' '), {
      timeout: AI_RUN_FINISH_TIMEOUT_MS,
    })
    .toContain(secret);
});
