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

/** The slice of the DOM library the hit test uses; the e2e project compiles without it. */
interface TaggedElement {
  closest: (selector: string) => TaggedElement | null;
  dataset: { testid?: string };
}
interface HitTesting {
  document: { elementFromPoint: (x: number, y: number) => TaggedElement | null };
}

interface ScrollingElement {
  scrollWidth: number;
  clientWidth: number;
}
interface Scrolling {
  document: { querySelectorAll: (selector: string) => Iterable<ScrollingElement> };
  getComputedStyle: (element: ScrollingElement) => { overflowX: string };
}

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

test('the top bar answers a finger over 44 px while its buttons stay small', async ({ page }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const topbar = page.getByTestId('topbar');
  await expect(topbar.getByTestId('toggle-context')).toBeVisible();

  for (const testId of ['toggle-sidebar', 'open-search-compact', 'toggle-context']) {
    const button = topbar.getByTestId(testId);
    const box = (await button.boundingBox())!;
    // Drawn at its own size: the top bar still fits one line at 360 px ...
    expect(box.height).toBeLessThan(44);
    // ... and a tap 21 px below or above its centre still lands on it.
    const centreX = box.x + box.width / 2;
    const centreY = box.y + box.height / 2;
    for (const y of [centreY - 21, centreY + 21]) {
      const hit = await page.evaluate(
        ([x, at]) => {
          const browser = globalThis as unknown as HitTesting;
          return browser.document.elementFromPoint(x, at)?.closest('[data-testid]')?.dataset.testid;
        },
        [centreX, y] as const,
      );
      expect(hit, `${testId} answers at y = ${Math.round(y)}`).toBe(testId);
    }
  }
});

test('the start page does not scroll sideways under a long title', async ({ page, baseURL }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers: { origin: baseURL as string },
    data: {
      title: `Eine Seite mit einem recht langen Titel für die Startseite ${Date.now().toString(36)}`,
      type: 'PAGE',
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };

  await page.goto(`/arbeitsbereich/${workspaceId}`);
  await expect(page.getByTestId(`overview-page-${id}`)).toBeVisible({ timeout: 30_000 });
  const sideways = await page.evaluate(() => {
    const browser = globalThis as unknown as Scrolling;
    return Array.from(browser.document.querySelectorAll('*'))
      .filter((element) => {
        const overflow = browser.getComputedStyle(element).overflowX;
        return (
          (overflow === 'auto' || overflow === 'scroll') &&
          element.scrollWidth > element.clientWidth + 1
        );
      })
      .map((element) => `${element.scrollWidth}/${element.clientWidth}`);
  });
  expect(sideways, 'no container scrolls sideways').toEqual([]);
});

test('the search keeps its save button inside the page margin', async ({ page }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await page.goto(`/arbeitsbereich/${workspaceIdFrom(page)}/suche`);
  const save = page.getByTestId('saved-query-save');
  await expect(save).toBeVisible({ timeout: 30_000 });
  const box = (await save.boundingBox())!;
  // The page keeps a margin of 1.5rem on either side.
  expect(box.x + box.width).toBeLessThanOrEqual(360 - 16);
});
