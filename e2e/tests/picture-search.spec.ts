import { expect, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * A picture is found by what it shows, and the hit opens at it (issue #463,
 * ADR-155). The one part no other test covers is the deployment's own vision
 * model and the sweep's clock, so this waits for both, up to five minutes. The
 * file's name says nothing, and the page holds none of the words searched for.
 */
test('a picture on a page is found by the words in it', async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const headers = { origin: new URL(page.url()).origin };
  const setting = `/api/workspaces/${workspaceId}/settings`;
  // A made-up place, so only the picture can have said it.
  const word = `Zelthafen${Date.now().toString(36).replace(/[0-9]/g, '').toUpperCase()}`;

  // What the workspace had decided itself is put back at the end.
  const configured = (await (await page.request.get(setting)).json()) as {
    settings: Record<string, unknown>;
    overriddenKeys: string[];
  };
  const decided = configured.overriddenKeys.includes('search.describePictures');
  const before = configured.settings['search.describePictures'];

  const drawn = await page.evaluate((text) => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 500;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no canvas');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 900, 500);
    context.fillStyle = 'black';
    context.font = 'bold 64px sans-serif';
    context.fillText(text, 60, 200);
    context.fillText('Eingang links', 60, 320);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  }, word);

  const created = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers,
    data: { title: `Bildersuche ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const documentId = ((await created.json()) as { id: string }).id;

  try {
    const on = await page.request.patch(setting, {
      headers,
      data: { 'search.describePictures': true },
    });
    expect(on.ok(), await on.text()).toBeTruthy();

    await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
    await expect(page.getByTestId('editor-surface')).toBeVisible();
    await page.getByTestId('editor-surface').click();
    await page.keyboard.type('/bild');
    await page.getByTestId('slash-option-image').click();
    await page.setInputFiles('[data-testid="block-file-input"]', {
      name: 'IMG_0423.png',
      mimeType: 'image/png',
      buffer: Buffer.from(drawn, 'base64'),
    });
    await expect(page.locator('.exocortex-editor img[src*="/api/attachments/"]')).toBeVisible();

    interface Hit {
      documentId: string;
      blockId: string | null;
      attachment: { filename: string } | null;
    }
    let hit: Hit | undefined;
    await expect
      .poll(
        async () => {
          const answer = await page.request.get(
            `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(word)}`,
          );
          const { results } = (await answer.json()) as { results: Hit[] };
          hit = results.find((result) => result.documentId === documentId);
          return hit?.attachment?.filename ?? null;
        },
        { timeout: 300_000, intervals: [5_000] },
      )
      .toBe('IMG_0423.png');
    expect(hit?.blockId).not.toBeNull();
  } finally {
    await page.request.patch(setting, {
      headers,
      data: decided
        ? { 'search.describePictures': before }
        : { reset: ['search.describePictures'] },
    });
    await page.request.delete(`/api/documents/${documentId}`, { headers });
  }
});
