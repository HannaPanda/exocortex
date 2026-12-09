import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

async function openCalendarSettings(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  await page.goto(`${new URL(page.url()).pathname}?einstellungen=calendars`);
  await expect(page.getByTestId('calendar-connect-form')).toBeVisible({ timeout: 30_000 });
}

/**
 * One's own calendar (issue #379, ADR-109). No real calendar is touched: the
 * address is this host's own, which the guarded fetch refuses before any
 * connection opens, so what is proven is the path from the form through the
 * API's check to a sentence a person can act on, and that nothing is stored.
 */
test.describe('Eigener Kalender', () => {
  test('a private address is refused, by the test and by connecting', async ({ page }) => {
    await openCalendarSettings(page);
    const before = await page.request.get('/api/me/calendars');
    const countBefore = ((await before.json()) as { accounts: unknown[] }).accounts.length;

    await page.getByLabel('Adresse (CalDAV)').fill('https://127.0.0.1/dav/');
    await page.getByLabel('Benutzername').fill('e2e');
    await page.getByLabel('Passwort', { exact: true }).fill('nicht-echt');

    await page.getByTestId('calendar-test').click();
    await expect(page.getByTestId('calendar-test-problem')).toContainText(
      'nicht öffentlich erreichbar',
    );

    await page.getByTestId('calendar-connect').click();
    await expect(page.getByTestId('calendar-connect-error')).toContainText(
      'nicht öffentlich erreichbar',
    );

    const after = await page.request.get('/api/me/calendars');
    const body = await after.text();
    expect((JSON.parse(body) as { accounts: unknown[] }).accounts).toHaveLength(countBefore);
    expect(body).not.toContain('nicht-echt');
  });

  test('an address without https cannot be sent', async ({ page }) => {
    await openCalendarSettings(page);
    await page.getByLabel('Adresse (CalDAV)').fill('http://dav.example.org/');
    await page.getByLabel('Benutzername').fill('e2e');
    await page.getByLabel('Passwort', { exact: true }).fill('nicht-echt');
    await expect(page.getByText('muss mit https:// beginnen')).toBeVisible();
    await expect(page.getByTestId('calendar-test')).toBeDisabled();
    await expect(page.getByTestId('calendar-connect')).toBeDisabled();
  });
});
