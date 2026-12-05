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

/** The `data-testid` of the control a tap at this point lands on. */
async function hitAt(page: Page, x: number, y: number): Promise<string | undefined> {
  return page.evaluate(
    ([atX, atY]) => {
      const browser = globalThis as unknown as HitTesting;
      return browser.document.elementFromPoint(atX, atY)?.closest('[data-testid]')?.dataset.testid;
    },
    [x, y] as const,
  );
}

async function boxOf(
  control: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(control).toBeVisible({ timeout: 30_000 });
  return (await control.boundingBox())!;
}

/** Pages this file created, archived again however a test ended. */
const pages: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  for (const id of pages.splice(0)) {
    await request.post(`/api/documents/${id}/archive`, { headers: { origin: baseURL as string } });
  }
});

test('the page tree, the path and the context tabs answer a finger', async ({ page, baseURL }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const create = async (data: Record<string, unknown>): Promise<string> => {
    const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
      headers: { origin: baseURL as string },
      data: { type: 'PAGE', ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const parentId = await create({ title: `Handy-Baum ${Date.now().toString(36)}` });
  pages.push(parentId);
  const childId = await create({ title: 'Unterseite', parentId });

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${childId}`);
  await waitForCollaboration(page);

  // The path: every step is as tall as its bar and at least 44 px wide.
  const step = await boxOf(page.getByTestId('breadcrumb-workspace'));
  expect(step.height).toBeGreaterThanOrEqual(44);
  expect(step.width).toBeGreaterThanOrEqual(44);

  // The tree: only the chevron and the ⋯, each answering 44 px of the row.
  await page.getByTestId('toggle-sidebar').tap();
  // The workspace's tree may be long; a hit test only sees what is on screen.
  await page.getByTestId(`tree-item-${parentId}`).scrollIntoViewIfNeeded();
  const row = await boxOf(page.getByTestId(`tree-item-${parentId}`));
  await expect(page.getByTestId(`tree-create-child-${parentId}`)).toBeHidden();
  const middle = row.y + row.height / 2;
  const toggle = await boxOf(page.getByTestId(`tree-toggle-${parentId}`));
  const actions = await boxOf(page.getByTestId(`tree-actions-${parentId}`));
  // 44 px across: 8 px before the drawn chevron and its 36 px.
  expect(await hitAt(page, toggle.x - 6, middle)).toBe(`tree-toggle-${parentId}`);
  expect(await hitAt(page, toggle.x + toggle.width - 2, middle)).toBe(`tree-toggle-${parentId}`);
  expect(toggle.width + 8).toBeGreaterThanOrEqual(44);
  expect(await hitAt(page, actions.x - 18, middle)).toBe(`tree-actions-${parentId}`);
  // The symbol opens the page, like the rest of the row.
  const icon = await boxOf(page.getByTestId(`tree-icon-${parentId}`));
  expect(await hitAt(page, icon.x + icon.width / 2, middle)).toBe(`tree-link-${parentId}`);
  // "Symbol ändern" and "Unterseite" are in the row's menu.
  await page.getByTestId(`tree-actions-${parentId}`).tap();
  await expect(page.getByTestId(`tree-change-icon-${parentId}`)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The context panel's tabs are really 44 px tall.
  await page.getByTestId('toggle-context').tap();
  const tab = await boxOf(page.getByTestId('context-tab-ai'));
  expect(tab.height).toBeGreaterThanOrEqual(44);

  // The chat's small controls hear a finger over 44 px as well.
  const chip = page.getByTestId('ai-context-remove').or(page.getByTestId('ai-context-add'));
  const control = await boxOf(chip);
  const testId = await chip.getAttribute('data-testid');
  const centreX = control.x + control.width / 2;
  const centreY = control.y + control.height / 2;
  for (const y of [centreY - 21, centreY + 21]) {
    expect(await hitAt(page, centreX, y), `${testId} answers at y = ${Math.round(y)}`).toBe(testId);
  }
});

test('a database view answers a finger at its tabs and column edges', async ({ page, baseURL }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const origin = baseURL as string;
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers: { origin },
    data: { title: `Handy-Datenbank ${Date.now().toString(36)}`, type: 'COLLECTION' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id: databaseId } = (await response.json()) as { id: string };
  pages.push(databaseId);
  const view = await page.request.post(`/api/documents/${databaseId}/views`, {
    headers: { origin },
    data: { type: 'TABLE', name: 'Tabelle' },
  });
  expect(view.ok(), await view.text()).toBe(true);
  const { id: viewId } = (await view.json()) as { id: string };

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${databaseId}`);
  const tab = await boxOf(page.getByTestId(`view-tab-${viewId}`));
  expect(tab.height).toBeGreaterThanOrEqual(44);
  const head = await boxOf(page.getByTestId('title-column-menu'));
  expect(head.height).toBeGreaterThanOrEqual(44);

  // The width handle hears 44 px before the column's edge, and the column's
  // menu keeps its whole name, ⋮ included.
  const handle = await boxOf(page.getByTestId('column-resize'));
  const middle = handle.y + handle.height / 2;
  expect(await hitAt(page, handle.x + handle.width - 43, middle)).toBe('column-resize');
  expect(await hitAt(page, head.x + head.width - 2, middle)).toBe('title-column-menu');
});
