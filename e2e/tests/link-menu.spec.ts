import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials, waitForCollaboration } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** A fresh page with one external link, the caret behind it. */
async function pageWithLink(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await createPage(page, `Linkmenü ${Date.now().toString(36)}`);
  const surface = page.getByTestId('editor-surface');
  await expect(surface).toBeVisible();
  await surface.click();
  await waitForCollaboration(page);
  // The trailing space fires the autolink input rule.
  await page.keyboard.type('Siehe https://example.com/ und mehr');
  await expect(page.locator('.exocortex-editor a[data-link-kind="external"]')).toHaveCount(1);
}

/**
 * The menu at a link (issue #293): it comes when the mouse rests on a link
 * and when the caret stands in one, shows the address, opens, copies, edits
 * and removes, is reached with Tab, and a tap on a phone opens it instead of
 * following the link.
 */
test.describe('link menu', () => {
  test('a resting mouse opens it; it copies, edits and removes the link', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await pageWithLink(page);
    const anchor = page.locator('.exocortex-editor a[data-link-kind="external"]');

    await anchor.hover();
    const menu = page.getByTestId('link-hover-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('link-bubble-target')).toHaveText('https://example.com/');

    await menu.getByTestId('link-bubble-copy').click();
    await expect(menu.getByTestId('link-bubble-copy')).toHaveAttribute('data-state', 'copied');
    // The e2e project has no DOM types; the expression runs in the page.
    expect(await page.evaluate('navigator.clipboard.readText()')).toBe('https://example.com/');

    // Leaving it closes it again.
    await page.mouse.move(0, 0);
    await expect(menu).toBeHidden();

    // "Bearbeiten" moves into the caret's editor and changes the whole link.
    await anchor.hover();
    await expect(menu).toBeVisible();
    await menu.getByTestId('link-bubble-edit').click();
    const input = page.getByTestId('link-input');
    await expect(input).toBeVisible();
    await input.fill('https://example.org/');
    await input.press('Enter');
    await expect(anchor).toHaveAttribute('href', 'https://example.org/');
    await expect(page.locator('.exocortex-editor a')).toHaveCount(1);
    await expect(anchor).toHaveText('https://example.com/');

    await page.keyboard.press('End');
    await anchor.hover();
    await expect(menu).toBeVisible();
    await menu.getByTestId('link-bubble-remove').click();
    await expect(page.locator('.exocortex-editor a')).toHaveCount(0);
    await expect(page.getByTestId('editor-surface')).toContainText(
      'Siehe https://example.com/ und',
    );
  });

  test('"Öffnen" takes an external address to a new tab and keeps this one', async ({
    page,
    context,
  }) => {
    await pageWithLink(page);
    const documentUrl = page.url();
    await page.locator('.exocortex-editor a[data-link-kind="external"]').hover();
    const menu = page.getByTestId('link-hover-menu');
    await expect(menu).toBeVisible();

    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      menu.getByTestId('link-bubble-open').click(),
    ]);
    await popup.waitForLoadState('domcontentloaded');
    expect(popup.url()).toContain('example.com');
    await popup.close();
    // Issue #381: the workspace is never replaced by the address.
    expect(page.url()).toBe(documentUrl);
  });

  test('the caret in a link shows it; Tab goes in, Escape back', async ({ page }) => {
    await pageWithLink(page);
    // Back into the link: past " und mehr" and three characters of the address.
    for (let step = 0; step < ' und mehr'.length + 3; step += 1) {
      await page.keyboard.press('ArrowLeft');
    }
    const bubble = page.getByTestId('link-bubble');
    await expect(bubble).toBeVisible();
    await expect(page.getByTestId('link-hover-menu')).toHaveCount(0);

    await page.keyboard.press('Tab');
    await expect(bubble.getByTestId('link-bubble-open')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(bubble.getByTestId('link-bubble-copy')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-surface')).toBeFocused();

    // The caret's editor changes the whole link, not only the next character.
    await bubble.getByTestId('link-bubble-edit').click();
    const input = page.getByTestId('link-input');
    await expect(input).toHaveValue('https://example.com/');
    await input.fill('https://example.net/');
    await input.press('Enter');
    const anchor = page.locator('.exocortex-editor a[data-link-kind="external"]');
    await expect(anchor).toHaveCount(1);
    await expect(anchor).toHaveAttribute('href', 'https://example.net/');
    await expect(anchor).toHaveText('https://example.com/');
  });
});

test.describe('link menu on a phone', () => {
  test.use({ hasTouch: true });

  test('a tap on a link opens its menu instead of following it', async ({ page, context }) => {
    await pageWithLink(page);
    const anchor = page.locator('.exocortex-editor a[data-link-kind="external"]');
    let opened = false;
    context.on('page', () => {
      opened = true;
    });

    await anchor.tap();
    const bubble = page.getByTestId('link-bubble');
    await expect(bubble).toBeVisible();
    await expect(bubble.getByTestId('link-bubble-open')).toBeVisible();
    // Give a wrongly followed link the time to open its tab.
    await page.waitForTimeout(500);
    expect(opened).toBe(false);
  });
});
