import { expect, type Page, test } from '@playwright/test';

import { testBaseUrl } from '../support/env';
import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #371: the accent colour the interface draws in.
 *
 * What only a browser shows: the account's choice lands on `<html
 * data-accent>`, from the first response (the cookie) and from the settings
 * dialog, and it really swaps the signal tokens while the logo keeps its
 * amber. The preference round trip is unit-tested in the API and the
 * contracts, the contrast in DESIGN.md.
 */

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const BASE_URL = testBaseUrl();

/** The API refuses a write without the page's origin (CSRF). */
function origin(page: Page): { origin: string } {
  return { origin: new URL(page.url() === 'about:blank' ? BASE_URL : page.url()).origin };
}

async function setAccent(page: Page, accent: string): Promise<void> {
  const response = await page.request.patch('/api/me/preferences', {
    data: { accent },
    headers: origin(page),
  });
  expect(response.ok(), await response.text()).toBe(true);
}

// Browser code as strings: this workspace compiles without the DOM types.
function rootAccent(page: Page): Promise<string | null> {
  return page.evaluate<string | null>("document.documentElement.getAttribute('data-accent')");
}

function rootPrimary(page: Page): Promise<string> {
  return page.evaluate<string>(
    "getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()",
  );
}

test.describe('accent colour (issue #371)', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterEach(async ({ page }) => {
    await setAccent(page, 'amber');
  });

  test('the account choice reaches the page, from the first response and from the dialog', async ({
    page,
  }) => {
    await setAccent(page, 'violet');
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await expect.poll(() => rootAccent(page)).toBe('violet');
    const violet = await rootPrimary(page);

    // The cookie the server rendered from now says violet too.
    await page.reload();
    expect(await rootAccent(page)).toBe('violet');

    const url = new URL(page.url());
    await page.goto(`${url.pathname}?einstellungen=appearance`);
    await page.getByTestId('accent-colour').click();
    // Every dot shows its own colour, whichever one is chosen (issue #448).
    const dots = await page
      .locator('[role="option"] [data-accent]')
      .evaluateAll((elements) =>
        elements.map((dot) => dot.ownerDocument.defaultView?.getComputedStyle(dot).backgroundColor),
      );
    expect(new Set(dots).size).toBe(4);
    await page.getByRole('option', { name: 'Bernstein' }).click();
    await expect.poll(() => rootAccent(page)).toBe('amber');
    expect(await rootPrimary(page)).not.toBe(violet);

    // The logo is the brand, not the preference: still amber under blue.
    await page.keyboard.press('Escape');
    // Set through the API, so the cookie still says amber: the first frame
    // is amber and AccentSync corrects it once the account has answered.
    await setAccent(page, 'blue');
    await page.reload();
    await expect.poll(() => rootAccent(page)).toBe('blue');
    const logoFill = await page
      .locator('svg g[fill]')
      .first()
      .evaluate((element) => element.getAttribute('fill'));
    expect(logoFill?.toUpperCase()).toBe('#F9AA33');
  });
});
