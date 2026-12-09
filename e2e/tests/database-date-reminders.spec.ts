import { expect, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface ReminderList {
  reminders: { propertyId: string; leadMinutes: number; allDayHour: number }[];
}

test.describe('a reminder on a date column (issue #372)', () => {
  test('switches on in the column menu, shows a bell, tunes and switches off', async ({
    page,
    baseURL,
  }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const databaseId = await createDatabase(page, `Erinnerung ${Date.now().toString(36)}`);
    const headers = { origin: baseURL ?? '' };
    const created = await page.request.post(`/api/documents/${databaseId}/properties`, {
      headers,
      data: { type: 'DATE', name: 'Abgabe' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const propertyId = ((await created.json()) as { id: string }).id;
    await page.reload();

    const reminders = async (): Promise<ReminderList['reminders']> => {
      const response = await page.request.get(`/api/documents/${databaseId}/date-reminders`);
      expect(response.ok(), await response.text()).toBe(true);
      return ((await response.json()) as ReminderList).reminders;
    };

    const marker = page.getByTestId(`property-reminder-marker-${propertyId}`);
    await expect(page.getByTestId(`property-menu-${propertyId}`)).toBeVisible({ timeout: 15_000 });
    await expect(marker).toHaveCount(0);

    await page.getByTestId(`property-menu-${propertyId}`).click();
    await page.getByTestId(`property-reminder-${propertyId}`).click();
    await page.getByTestId(`date-reminder-${propertyId}`).click();
    await expect(marker).toBeVisible();
    await expect
      .poll(reminders)
      .toEqual([expect.objectContaining({ propertyId, leadMinutes: 0, allDayHour: 8 })]);

    // The lead time is chosen in the same popover.
    await page.getByTestId(`date-reminder-${propertyId}-lead`).click();
    await page.getByRole('option', { name: '15 Minuten vorher' }).click();
    await expect.poll(reminders).toEqual([expect.objectContaining({ leadMinutes: 15 })]);

    // Switched off again, the bell goes and the row with it.
    await page.getByTestId(`date-reminder-${propertyId}`).click();
    await expect(marker).toHaveCount(0);
    await expect.poll(reminders).toEqual([]);

    // A column of another type cannot remind.
    const text = await page.request.post(`/api/documents/${databaseId}/properties`, {
      headers,
      data: { type: 'TEXT', name: 'Notiz' },
    });
    const textId = ((await text.json()) as { id: string }).id;
    const refused = await page.request.patch(
      `/api/documents/${databaseId}/properties/${textId}/reminder`,
      { headers, data: {} },
    );
    expect(refused.status()).toBe(400);

    await page.request.delete(`/api/documents/${databaseId}`, { headers });
  });
});
