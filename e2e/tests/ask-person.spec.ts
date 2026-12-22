import { expect, test } from '@playwright/test';

import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/** "Fragt nach" on a token (issue #445, ADR-151): off at first, and it stays as set. */
test('a person switches on being asked, and only for a token that can write', async ({
  page,
  baseURL,
}) => {
  const headers = { origin: baseURL ?? '' };
  const mark = Date.now().toString(36);
  const made: { id: string; name: string }[] = [];
  for (const scope of ['write', 'read']) {
    const response = await page.request.post('/api/me/api-tokens', {
      headers,
      data: { name: `Rückfrage ${scope} ${mark}`, scopes: [scope], expiresInDays: 1 },
    });
    const body = (await response.json()) as { token: { id: string; name: string } };
    made.push(body.token);
  }

  try {
    await page.goto('/arbeitsbereich?einstellungen=connections');
    const toggle = page.getByRole('switch', { name: new RegExp(`Rückfrage write ${mark}`) });
    await expect(toggle).not.toBeChecked();
    await expect(
      page.getByRole('switch', { name: new RegExp(`Rückfrage read ${mark}`) }),
    ).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toBeChecked();

    await page.reload();
    await expect(toggle).toBeChecked();
  } finally {
    for (const token of made) {
      await page.request.delete(`/api/me/api-tokens/${token.id}`, { headers });
    }
  }
});
