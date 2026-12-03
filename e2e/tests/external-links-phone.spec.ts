import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({
  storageState: storageStatePath('johanna'),
  hasTouch: true,
  viewport: { width: 412, height: 915 },
});

test.beforeAll(() => {
  requireSeedCredentials();
});

const FIREFOX_ANDROID = 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0';

/**
 * Playwright cannot put a page into an installed app's display mode, so the
 * one media query the decision reads answers as an installed app's does.
 */
const STANDALONE_DISPLAY_MODE = `
  const original = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    if (query !== '(display-mode: standalone)') return original(query);
    return {
      matches: true,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; },
    };
  };
`;

/** Answers every external address locally, so no test leaves the deployment. */
async function stubExternalSites(context: BrowserContext): Promise<void> {
  for (const site of ['https://example.com/**', 'https://example.org/**']) {
    await context.route(site, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Extern</title><p>extern</p>' }),
    );
  }
}

/**
 * A fresh document of this type, created through the API: at phone width the
 * page tree and its "new page" button are folded away.
 */
async function createDocument(
  page: Page,
  baseURL: string | undefined,
  type: 'PAGE' | 'COLLECTION',
  title: string,
): Promise<{ workspaceId: string; id: string }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers: { origin: baseURL ?? '' },
    data: { title: `${title} ${Date.now().toString(36)}`, type },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  return { workspaceId, id };
}

/** A fresh page holding one external link. */
async function pageWithLink(page: Page, baseURL: string | undefined): Promise<string> {
  const { workspaceId, id } = await createDocument(page, baseURL, 'PAGE', 'Externe Links');
  const write = await page.request.post(`/api/documents/${id}/content`, {
    headers: { origin: baseURL ?? '' },
    data: { markdown: 'Siehe [die Seite](https://example.com/) und mehr', mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(page.locator('.exocortex-editor a[data-link-kind="external"]')).toHaveCount(1, {
    timeout: 30_000,
  });
  return id;
}

/** A database with one row whose URL cell holds an openable address. */
async function databaseWithUrl(page: Page, baseURL: string | undefined): Promise<string> {
  const headers = { origin: baseURL ?? '' };
  const { workspaceId, id } = await createDocument(page, baseURL, 'COLLECTION', 'Adressen');
  const property = await page.request.post(`/api/documents/${id}/properties`, {
    headers,
    data: { type: 'URL', name: 'Link' },
  });
  expect(property.ok(), await property.text()).toBe(true);
  const propertyId = ((await property.json()) as { id: string }).id;
  const row = await page.request.post(`/api/documents/${id}/rows`, {
    headers,
    data: { title: 'Zeile', values: [{ propertyId, value: 'example.org/pfad' }] },
  });
  expect(row.ok(), await row.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await expect(page.getByTestId('cell-open-url')).toHaveCount(1, { timeout: 30_000 });
  return id;
}

async function remove(page: Page, baseURL: string | undefined, id: string): Promise<void> {
  await page.request.delete(`/api/documents/${id}`, { headers: { origin: baseURL ?? '' } });
}

/**
 * Opening a web address on a phone (issue #352). A tap on a link in the editor
 * opens its menu (issue #293), so "Öffnen" there is the way to follow it; it
 * used to do nothing at all. In the browser the address gets a new tab, as on
 * the desktop; in an installed app on Firefox for Android, which drops a new
 * tab, it opens in the app's own window.
 */
test.describe('web addresses on a phone, in the browser', () => {
  test('the link menu and the URL cell open a new tab', async ({ page, context, baseURL }) => {
    await stubExternalSites(context);
    const pageId = await pageWithLink(page, baseURL);
    await page.locator('.exocortex-editor a[data-link-kind="external"]').tap();
    const fromMenu = context.waitForEvent('page');
    await page.getByTestId('link-bubble').getByTestId('link-bubble-open').tap();
    await (await fromMenu).waitForURL('https://example.com/');

    const databaseId = await databaseWithUrl(page, baseURL);
    const fromCell = context.waitForEvent('page');
    await page.getByTestId('cell-open-url').tap();
    await (await fromCell).waitForURL('https://example.org/pfad');

    await remove(page, baseURL, databaseId);
    await remove(page, baseURL, pageId);
  });
});

test.describe('web addresses in an installed app on Firefox for Android', () => {
  test.use({ userAgent: FIREFOX_ANDROID });

  test.beforeEach(async ({ context }) => {
    await context.addInitScript({ content: STANDALONE_DISPLAY_MODE });
  });

  test('the link menu opens the address in the same window', async ({ page, context, baseURL }) => {
    await stubExternalSites(context);
    const pageId = await pageWithLink(page, baseURL);
    let opened = false;
    context.on('page', () => {
      opened = true;
    });
    await page.locator('.exocortex-editor a[data-link-kind="external"]').tap();
    await page.getByTestId('link-bubble').getByTestId('link-bubble-open').tap();
    await page.waitForURL('https://example.com/');
    expect(opened).toBe(false);
    await remove(page, baseURL, pageId);
  });

  test('the URL cell opens the address in the same window', async ({ page, context, baseURL }) => {
    await stubExternalSites(context);
    const databaseId = await databaseWithUrl(page, baseURL);
    let opened = false;
    context.on('page', () => {
      opened = true;
    });
    await page.getByTestId('cell-open-url').tap();
    await page.waitForURL('https://example.org/pfad');
    expect(opened).toBe(false);
    await remove(page, baseURL, databaseId);
  });
});
