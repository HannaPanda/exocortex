import { expect, test } from '@playwright/test';

import {
  createPage,
  requireSeedCredentials,
  waitForCollaboration,
  workspaceIdFrom,
} from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** The slice of the DOM library the paste uses; the e2e project compiles without it. */
interface ClipboardBrowser {
  DataTransfer: new () => { setData: (type: string, value: string) => void };
  ClipboardEvent: new (type: string, init: Record<string, unknown>) => unknown;
}

interface CopiedWindow {
  copiedForTest?: string;
  navigator: { clipboard: { writeText: (text: string) => Promise<void> } };
}

/**
 * Issue #276: "Link kopieren" in the page menu, and the copied address pasted
 * into another page becoming a page reference rather than a bare URL. The
 * decision behind the paste is tested in `page-address-paste.test.ts`; this is
 * the real menu, the real editor and the real lookup.
 */
test('a copied page link pastes as a reference to that page', async ({ page }) => {
  // The clipboard itself needs a permission headless browsers do not always
  // grant; what is proven here is what lands on it and what a paste makes.
  await page.addInitScript(() => {
    const target = globalThis as unknown as CopiedWindow;
    target.navigator.clipboard.writeText = (text: string) => {
      target.copiedForTest = text;
      return Promise.resolve();
    };
  });
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });

  const marker = Date.now().toString(36);
  const targetTitle = `Linkziel ${marker}`;
  const targetId = await createPage(page, targetTitle);
  const workspaceId = workspaceIdFrom(page);

  await page.getByTestId('document-actions').click();
  await page.getByTestId('copy-page-link').click();
  await expect(page.getByTestId('copy-page-link-status')).toHaveAttribute('data-state', 'copied');
  const copied = await page.evaluate(() => (globalThis as unknown as CopiedWindow).copiedForTest);
  expect(copied).toBe(
    `${new URL(page.url()).origin}/arbeitsbereich/${workspaceId}/seite/${targetId}`,
  );

  await createPage(page, `Linkquelle ${marker}`);
  await page.getByTestId('editor-surface').click();
  await waitForCollaboration(page);
  await page.keyboard.type('Siehe ');
  await page.getByTestId('editor-surface').evaluate((element, text) => {
    const browser = globalThis as unknown as ClipboardBrowser;
    const data = new browser.DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(
      new browser.ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }) as Event,
    );
  }, copied ?? '');

  const reference = page.locator('.exocortex-editor a[data-link-kind="internal"]');
  await expect(reference).toHaveText(targetTitle, { timeout: 15_000 });
  await expect(reference).toHaveAttribute('data-document-id', targetId);

  await reference.click();
  await page.waitForURL(new RegExp(`/seite/${targetId}$`), { timeout: 30_000 });
});
