import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface CopiedWindow {
  copiedForTest?: string;
  navigator: { clipboard: { writeText: (text: string) => Promise<void> } };
}

/**
 * Issue #388: every code block an answer draws carries its own copy button,
 * which copies that block's code and nothing else. The chat bubble and the
 * reader behind a public link draw code with the same component, so the
 * public link proves it without paying for a model call; the chat itself was
 * checked live.
 */
const SCRIPT = 'echo "eins"\nls -la /tmp';
const MARKDOWN = `Vorher.\n\n\`\`\`bash\n${SCRIPT}\n\`\`\`\n\nDazwischen.\n\n\`\`\`\nzwei\n\`\`\`\n`;

async function sharedReader(page: Page): Promise<() => Promise<void>> {
  // The clipboard itself needs a permission headless browsers do not always
  // grant; what is proven here is what lands on it.
  await page.addInitScript(() => {
    const target = globalThis as unknown as CopiedWindow;
    target.navigator.clipboard.writeText = (text: string) => {
      target.copiedForTest = text;
      return Promise.resolve();
    };
  });
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  // Through the API, because a phone hides the page tree a click would need.
  const created = await page.request.post(`/api/workspaces/${workspaceIdFrom(page)}/documents`, {
    data: { title: `Code kopieren ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: documentId } = (await created.json()) as { id: string };
  const write = await page.request.post(`/api/documents/${documentId}/content`, {
    data: { markdown: MARKDOWN, mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  const granted = await page.request.post(`/api/documents/${documentId}/shares`, {
    data: { kind: 'PUBLIC_LINK', scope: 'PAGE_ONLY' },
  });
  expect(granted.status(), await granted.text()).toBe(201);
  const { share } = (await granted.json()) as { share: { id: string; token: string } };
  // The reader shows the stored Markdown, which the worker derives a moment
  // after the write.
  await expect
    .poll(
      async () => {
        await page.goto(`/freigabe/${share.token}`);
        return page.getByTestId('chat-code-block').count();
      },
      { timeout: 60_000 },
    )
    .toBe(2);
  return async () => {
    await page.request.delete(`/api/shares/${share.id}`);
    await page.request.post(`/api/documents/${documentId}/archive`);
  };
}

test('a code block copies exactly its own code, and says so', async ({ page }) => {
  const cleanup = await sharedReader(page);
  try {
    const first = page.getByTestId('chat-code-block').first();
    const button = first.getByTestId('chat-copy-code');
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName('Code kopieren');

    await button.click();
    await expect(button).toHaveAttribute('data-state', 'copied');
    await expect(button).toHaveAccessibleName('Code kopiert');
    expect(await page.evaluate(() => (globalThis as unknown as CopiedWindow).copiedForTest)).toBe(
      SCRIPT,
    );

    // The keyboard reaches it right after the block, and the second block
    // copies its own content.
    const second = page.getByTestId('chat-code-block').nth(1);
    await second.locator('pre').focus();
    await page.keyboard.press('Tab');
    await expect(second.getByTestId('chat-copy-code')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as CopiedWindow).copiedForTest))
      .toBe('zwei');

    // The button stands above the code, never on it.
    const buttonBox = await button.boundingBox();
    const codeBox = await first.locator('code').boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(codeBox).not.toBeNull();
    if (buttonBox !== null && codeBox !== null) {
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(codeBox.y + 1);
    }
  } finally {
    await cleanup();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });

  test('the copy button is shown without hover and is a finger wide', async ({ page }) => {
    const cleanup = await sharedReader(page);
    try {
      const button = page.getByTestId('chat-code-block').first().getByTestId('chat-copy-code');
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    } finally {
      await cleanup();
    }
  });
});
