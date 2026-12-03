import { expect, type Locator, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Using eXocortex on a phone (issue #354): every control stays on the screen,
 * whatever the bar it sits in has to hold. Measured at the narrowest common
 * phone width.
 */
test.use({
  storageState: storageStatePath('johanna'),
  viewport: { width: 360, height: 780 },
  hasTouch: true,
  isMobile: true,
});

test.beforeAll(() => {
  requireSeedCredentials();
});

/** The conversations this test created, deleted again however it ended. */
const created: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  for (const id of created.splice(0)) {
    await request.delete(`/api/ai/conversations/${id}/permanent`, {
      headers: { origin: baseURL as string },
    });
  }
});

/** Asserts the control lies wholly inside the viewport, left and right. */
async function expectOnScreen(page: Page, control: Locator): Promise<void> {
  const box = await control.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box, 'the control is rendered').not.toBeNull();
  expect(box!.x, 'starts on the screen').toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, 'ends on the screen').toBeLessThanOrEqual(width);
}

test('a long chat title leaves the chat buttons on the screen', async ({ page, baseURL }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  // Through the API: at phone width the page tree and its button are folded away.
  const pageResponse = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers: { origin: baseURL as string },
    data: { title: `Handy-Chat ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(pageResponse.ok(), await pageResponse.text()).toBe(true);
  const { id: documentId } = (await pageResponse.json()) as { id: string };
  const title = `Zusammenfassung der langen Projektbesprechung ${Date.now().toString(36)}`;
  const response = await page.request.post('/api/ai/conversations', {
    data: { workspaceId, documentId, title },
    headers: { origin: baseURL as string },
  });
  expect(response.ok(), await response.text()).toBe(true);
  created.push(((await response.json()) as { conversation: { id: string } }).conversation.id);

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
  await waitForCollaboration(page);
  await page.getByTestId('toggle-context').tap();
  await page.getByTestId('ai-conversation-switcher').tap();
  await page
    .getByRole('menu')
    .getByTestId('ai-conversation-option')
    .filter({ hasText: title })
    .tap();
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(title.slice(0, 12));

  for (const control of [
    page.getByRole('button', { name: 'Neuer Chat', exact: true }),
    page.getByTestId('ai-expand'),
    page.getByTestId('ai-panel-menu'),
  ]) {
    await expectOnScreen(page, control);
  }

  // The button reached is the one that works: the chat takes the screen and
  // gives it back.
  await page.getByTestId('ai-expand').tap();
  await expect(page.getByTestId('ai-expand')).toHaveAccessibleName('Chat verkleinern');
  await expectOnScreen(page, page.getByTestId('ai-expand'));
  await page.getByTestId('ai-expand').tap();
  await expect(page.getByTestId('ai-expand')).toHaveAccessibleName('Chat bildschirmfüllend zeigen');
});
