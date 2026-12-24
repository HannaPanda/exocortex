import { expect, type Page, test } from '@playwright/test';

import { testBaseUrl } from '../support/env';
import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #299: how much the interface moves, and the focus mode.
 *
 * What only a browser shows: the account's choice lands on `<html
 * data-motion>` and changes what the stylesheet does (a collapsed transition
 * at "aus", a longer one at "mehr"); the selection toolbar glides once it has
 * been placed; and with the focus mode on, the chrome fades while the page is
 * written into and comes back with the pointer. The preference round trip is
 * unit-tested in the API and the contracts.
 */

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** The API refuses a write without the page's origin (CSRF). */
function origin(page: Page): { origin: string } {
  return { origin: new URL(page.url() === 'about:blank' ? BASE_URL : page.url()).origin };
}

const BASE_URL = testBaseUrl();

async function setPreferences(page: Page, body: Record<string, unknown>): Promise<void> {
  const response = await page.request.patch('/api/me/preferences', {
    data: body,
    headers: origin(page),
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function openNewPage(page: Page): Promise<{ workspaceId: string; documentId: string }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const created = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Bewegung ${Date.now().toString(36)}`, type: 'PAGE' },
    headers: origin(page),
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: documentId } = (await created.json()) as { id: string };
  const write = await page.request.post(`/api/documents/${documentId}/content`, {
    data: { markdown: 'Ein Satz zum Schreiben und Markieren.\n', mode: 'replace' },
    headers: origin(page),
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
  await waitForCollaboration(page);
  return { workspaceId, documentId };
}

async function trash(page: Page, documentId: string): Promise<void> {
  await page.request.delete(`/api/documents/${documentId}`, { headers: origin(page) });
}

// Browser code as strings: this workspace compiles without the DOM types.
function rootMotion(page: Page): Promise<string | null> {
  return page.evaluate<string | null>("document.documentElement.getAttribute('data-motion')");
}

/** `--duration-fast` in milliseconds; the minifier may write 200ms as .2s. */
async function durationFastMs(page: Page): Promise<number> {
  const value = await page.evaluate<string>(
    "getComputedStyle(document.documentElement).getPropertyValue('--duration-fast').trim()",
  );
  return value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000;
}

test.describe('motion (issue #299)', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterEach(async ({ page }) => {
    await setPreferences(page, { motion: 'subtle', typingFocus: false });
  });

  test('the account choice reaches the page, from the first response and from the dialog', async ({
    page,
  }) => {
    await setPreferences(page, { motion: 'more' });
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await expect.poll(() => rootMotion(page)).toBe('more');
    expect(await durationFastMs(page)).toBe(200);

    // The cookie the server rendered from now says "mehr" too.
    await page.reload();
    expect(await rootMotion(page)).toBe('more');

    const url = new URL(page.url());
    await page.goto(`${url.pathname}?einstellungen=appearance`);
    await page.getByTestId('motion-level').click();
    await page.getByRole('option', { name: 'Aus' }).click();
    await expect.poll(() => rootMotion(page)).toBe('off');

    // Stillness collapses every transition, the way reduced motion does.
    const collapsed = await page
      .getByTestId('motion-level')
      .evaluate(
        (element) =>
          element.ownerDocument.defaultView?.getComputedStyle(element).transitionDuration ?? '',
      );
    expect(collapsed.split(',').every((value: string) => parseFloat(value) < 0.001)).toBe(true);
  });

  test('the selection toolbar glides once it has been placed', async ({ page }) => {
    const { documentId } = await openNewPage(page);
    try {
      const sentence = page.locator('.exocortex-editor-canvas p', { hasText: 'Ein Satz' });
      await sentence.click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Shift+ArrowRight');
      const toolbar = page.getByTestId('selection-toolbar');
      await expect(toolbar).toBeVisible();
      const menu = toolbar.locator('xpath=..');
      await expect(menu).toHaveAttribute('data-glide', '');
      expect(
        await menu.evaluate(
          (element) =>
            element.ownerDocument.defaultView?.getComputedStyle(element).transitionProperty,
        ),
      ).toBe('left, top');
    } finally {
      await trash(page, documentId);
    }
  });

  test('the focus mode fades the chrome while writing and brings it back with a deliberate movement', async ({
    page,
  }) => {
    await setPreferences(page, { typingFocus: true });
    const { documentId } = await openNewPage(page);
    try {
      const topbar = page.getByTestId('topbar');
      const opacity = () =>
        topbar.evaluate(
          (element) => element.ownerDocument.defaultView?.getComputedStyle(element).opacity,
        );
      const sentence = page.locator('.exocortex-editor-canvas p', { hasText: 'Ein Satz' });
      await sentence.click();
      await page.keyboard.press('End');
      // A shortcut is no writing: the chrome stays.
      await page.keyboard.press('Control+b');
      await page.keyboard.press('Control+b');
      expect(await opacity()).toBe('1');

      const before = await sentence.boundingBox();
      await page.keyboard.type(' Weiter');
      // Five seconds, so after one of them most of it is still there (issue #449).
      await page.waitForTimeout(1_000);
      expect(Number(await opacity())).toBeGreaterThan(0.6);
      await expect.poll(opacity, { timeout: 10_000 }).toBe('0');
      // Nothing moved: the line being written stays where it was.
      const after = await sentence.boundingBox();
      expect(after?.y).toBe(before?.y);
      expect(after?.x).toBe(before?.x);

      // Issue #355: a twitch of the pointer is no reach for the chrome.
      // The click left the pointer at the sentence's centre.
      const x = (after?.x ?? 0) + (after?.width ?? 0) / 2;
      const y = (after?.y ?? 0) + (after?.height ?? 0) / 2;
      await page.mouse.move(x + 3, y + 2);
      await page.mouse.move(x, y + 4);
      await page.waitForTimeout(1_000);
      expect(await opacity()).toBe('0');

      // A deliberate movement brings it back, softly: over duration-return
      // on the gentle in-out curve rather than the quint ease-out.
      await page.mouse.move(x + 200, y + 120, { steps: 12 });
      await expect.poll(opacity, { timeout: 5_000 }).toBe('1');
      expect(
        await topbar.evaluate((element) => {
          const style = element.ownerDocument.defaultView?.getComputedStyle(element);
          return [style?.transitionDuration, style?.transitionTimingFunction];
        }),
      ).toEqual(['1.5s', 'cubic-bezier(0.37, 0, 0.63, 1)']);
    } finally {
      await trash(page, documentId);
    }
  });
});
