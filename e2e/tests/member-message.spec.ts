import { type APIRequestContext, expect, test } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { apiSignIn, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * A short message to a member, as push (issue #394, ADR-117).
 *
 * Only between the two seed accounts, which share "Exocortex Team" and
 * nothing else: a test that sends a real notification must never reach a real
 * person. Each run spends one of the ten messages an hour the pair may send,
 * which is why the limit itself is pinned down by the integration test and
 * not here.
 */

test.describe('member message in the browser', () => {
  test.use({ storageState: storageStatePath('johanna') });

  test.beforeAll(() => {
    requireSeedCredentials();
  });

  test('sends from the palette and says what became of it', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await expect(page.getByTestId('page-tree')).toBeVisible({ timeout: 30_000 });

    await page.getByTestId('open-search').click();
    await page.keyboard.type('nachricht an');
    await expect(page.getByRole('listbox').getByRole('option').first()).toContainText(
      'Nachricht an ein Mitglied schicken',
    );
    await page.keyboard.press('Enter');

    const dialog = page.getByTestId('member-message-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('member-message-recipient').click();
    await page.getByRole('option', { name: 'Stefan' }).click();
    await page.getByTestId('member-message-title').fill('E2E-Test');
    await page.getByTestId('member-message-body').fill('Eine Testnachricht aus dem E2E-Lauf.');
    await page.getByTestId('member-message-send').click();

    // Whether a device of the seed account listens is not this test's to know;
    // that the dialog says one of the two outcomes, and empties itself, is.
    await expect(page.getByTestId('member-message-outcome')).toContainText('Stefan', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('member-message-title')).toHaveValue('');
  });
});

test.describe('member message over the API', () => {
  let api: APIRequestContext;
  let origin: string;

  test.beforeAll(async ({ playwright, baseURL }) => {
    requireSeedCredentials();
    origin = baseURL as string;
    api = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
    await apiSignIn(api, 'johanna', origin);
  });

  test.afterAll(async () => {
    await api.dispose();
  });

  test('lists the other seed account and refuses a stranger and an overlong title', async () => {
    const listed = await api.get(`${origin}/api/me/messages/recipients`);
    expect(listed.ok(), await listed.text()).toBe(true);
    const { recipients } = (await listed.json()) as {
      recipients: { userId: string; name: string; connection: string }[];
    };
    const stefan = recipients.find((recipient) => recipient.name === 'Stefan');
    expect(stefan?.connection).toBe('workspace');

    const stranger = await api.post(`${origin}/api/me/messages`, {
      data: { recipientId: 'nobody-here-at-all', title: 'Hallo', body: 'Niemand.' },
    });
    expect(stranger.status()).toBe(404);

    const tooLong = await api.post(`${origin}/api/me/messages`, {
      data: { recipientId: stefan?.userId, title: 'x'.repeat(81), body: 'Zu lang.' },
    });
    expect(tooLong.status()).toBe(400);
  });
});
