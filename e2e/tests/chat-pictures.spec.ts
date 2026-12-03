import { expect, type Page, test } from '@playwright/test';

import { AI_RUN_FINISH_TIMEOUT_MS, AI_TEST_TIMEOUT_MS } from '../support/ai-run';
import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #350: a picture a run drew stands under its answer, and "In die
 * Seite" puts a copy of it into the open page at the cursor.
 *
 * No picture is paid for: drawing is the worker's (covered by its unit
 * tests), and what the chat shows is the conversation's `runPictures`. The
 * test answers that read with a picture it uploaded itself, under the run of
 * one real, short text answer. The copy and the insert are real.
 */

const conversations: string[] = [];
const pages: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  const headers = { origin: baseURL as string };
  for (const id of conversations.splice(0)) {
    await request.delete(`/api/ai/conversations/${id}/permanent`, { headers });
  }
  for (const id of pages.splice(0)) {
    await request.post(`/api/documents/${id}/archive`, { headers });
  }
});

/** A valid 1x1 PNG. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function rememberConversation(page: Page): void {
  page.on('response', (response) => {
    if (
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/ai/conversations' &&
      response.ok()
    ) {
      void response
        .json()
        .then((body: { conversation: { id: string } }) => conversations.push(body.conversation.id));
    }
  });
}

test('shows a drawn picture under its answer and puts a copy into the open page', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS);
  rememberConversation(page);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = /\/arbeitsbereich\/([a-z0-9]+)/.exec(page.url())?.[1] ?? '';

  const marker = Date.now().toString(36);
  const documentId = await createPage(page, `Bild ${marker}`);
  pages.push(documentId);

  // The picture the "run" drew: a file the reader can read.
  const upload = await page.request.post(`/api/workspaces/${workspaceId}/attachments`, {
    headers: { origin: baseURL as string },
    multipart: {
      documentId,
      file: { name: 'ki-bild.png', mimeType: 'image/png', buffer: PIXEL },
    },
  });
  expect(upload.ok()).toBe(true);
  const source = ((await upload.json()) as { attachment: { id: string; createdAt: string } })
    .attachment;

  await page.route(/\/api\/ai\/conversations\/[a-z0-9]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      lastRun: { id: string } | null;
      runPictures?: unknown[];
    };
    if (body.lastRun !== null) {
      body.runPictures = [
        {
          runId: body.lastRun.id,
          pictures: [
            {
              id: source.id,
              filename: 'ki-bild.png',
              mimeType: 'image/png',
              byteSize: PIXEL.byteLength,
              description: null,
              textState: 'none',
              screening: null,
              createdAt: source.createdAt,
            },
          ],
        },
      ];
    }
    await route.fulfill({ response, json: body });
  });

  const surface = page.getByTestId('editor-surface');
  await surface.click();
  await page.keyboard.type('Oben');

  await page.getByTestId('context-tab-ai').click();
  await page.getByTestId('ai-input').fill(`Antworte nur mit dem Wort ok${marker}.`);
  await page.getByTestId('ai-send').click();

  const picture = page.getByTestId('ai-run-picture');
  await expect(picture).toBeVisible({ timeout: AI_RUN_FINISH_TIMEOUT_MS });
  await expect(page.getByTestId('ai-run-picture-download')).toHaveAttribute(
    'href',
    `/api/attachments/${source.id}/download`,
  );

  await surface.getByText('Oben', { exact: true }).click();
  await page.getByTestId('ai-run-picture-insert').click();

  // A copy on this page, not the file the chat shows.
  const image = surface.locator('img[src^="/api/attachments/"]');
  await expect(image).toHaveCount(1);
  await expect(image).not.toHaveAttribute('src', new RegExp(source.id));
});
