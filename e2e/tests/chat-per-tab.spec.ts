import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * One chat per browser tab and per page (issue #231).
 *
 * Two tabs of one browser share `localStorage` and nothing else, which is
 * exactly the situation the issue describes: choosing a chat in one tab used
 * to switch the other along. The conversations are created through the API
 * without a single message, so no model is asked and nothing has to be paid
 * for; they are deleted again at the end, and the pages go with the run's
 * cleanup.
 */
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

async function choose(page: Page, title: string): Promise<void> {
  await page.getByTestId('ai-conversation-switcher').click();
  await page.getByRole('menu').getByText(title, { exact: true }).click();
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(title);
}

/**
 * Opens the switcher and checks that exactly the named chat is marked as the
 * open one (issue #349), then closes the menu by choosing that chat again.
 */
async function expectMarked(page: Page, title: string): Promise<void> {
  await page.getByTestId('ai-conversation-switcher').click();
  const options = page.getByRole('menu').getByTestId('ai-conversation-option');
  const marked = options.and(page.locator('[aria-current="true"]'));
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText(title);
  await marked.click();
  await expect(page.getByRole('menu')).toBeHidden();
}

async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('context-tab-ai').click();
  await expect(page.getByTestId('ai-conversation-switcher')).toBeVisible({ timeout: 30_000 });
}

test('keeps a chat chosen in one tab out of the other, and each page keeps its own', async ({
  page,
  baseURL,
}) => {
  const origin = baseURL as string;
  const suffix = Date.now().toString(36);

  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const pageA = await createPage(page, `Chat je Tab A ${suffix}`);
  const workspaceId = workspaceIdFrom(page);
  const urlA = page.url();

  const titles = { first: `Tabchat eins ${suffix}`, second: `Tabchat zwei ${suffix}` };
  for (const title of [titles.first, titles.second]) {
    const response = await page.request.post('/api/ai/conversations', {
      data: { workspaceId, documentId: pageA, title },
      headers: { origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    created.push(((await response.json()) as { conversation: { id: string } }).conversation.id);
  }

  // The panel listed the workspace's conversations before these existed.
  await page.reload();
  await openPanel(page);
  await choose(page, titles.first);

  // A second tab of the same browser starts from the latest choice ...
  const other = await page.context().newPage();
  await other.goto(urlA);
  await openPanel(other);
  await expect(other.getByTestId('ai-conversation-switcher')).toContainText(titles.first);

  // ... and goes its own way from then on.
  await choose(other, titles.second);
  await expectMarked(other, titles.second);
  await page.bringToFront();
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(titles.first);
  await page.reload();
  await openPanel(page);
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(titles.first);
  await other.reload();
  await openPanel(other);
  await expect(other.getByTestId('ai-conversation-switcher')).toContainText(titles.second);

  // Inside one tab the chat walks along to a page that has none yet, and a
  // page that had one gets it back.
  await createPage(other, `Chat je Tab B ${suffix}`);
  await openPanel(other);
  await expect(other.getByTestId('ai-conversation-switcher')).toContainText(titles.second);
  await choose(other, titles.first);
  await other.goto(urlA);
  await openPanel(other);
  await expect(other.getByTestId('ai-conversation-switcher')).toContainText(titles.second);
  await other.goBack();
  await openPanel(other);
  await expect(other.getByTestId('ai-conversation-switcher')).toContainText(titles.first);
  await other.close();
});

/**
 * The switcher reaches past its first five (issue #377): the box at the top
 * finds a chat by its title, typed into an open menu, the open chat stays
 * listed and marked although six newer ones push it off the first page, and
 * "Mehr anzeigen" loads the next five without closing the menu.
 */
test('finds an older chat by its title, keeps it marked and loads more', async ({
  page,
  baseURL,
}) => {
  const origin = baseURL as string;
  const suffix = Date.now().toString(36);

  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await createPage(page, `Chatsuche ${suffix}`);
  const workspaceId = workspaceIdFrom(page);

  const oldTitle = `Alter Suchchat ${suffix}`;
  const titles = [oldTitle, ...Array.from({ length: 6 }, (_, i) => `Neuer Chat ${i} ${suffix}`)];
  for (const title of titles) {
    const response = await page.request.post('/api/ai/conversations', {
      data: { workspaceId, title },
      headers: { origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    created.push(((await response.json()) as { conversation: { id: string } }).conversation.id);
  }
  await page.reload();
  await openPanel(page);

  // Typed straight into the open menu: the box has the focus and keeps the
  // characters from the menu's typeahead.
  await page.getByTestId('ai-conversation-switcher').click();
  const search = page.getByTestId('ai-conversation-search');
  await expect(search).toBeFocused();
  await page.keyboard.type(`alter suchchat ${suffix}`);
  const options = page.getByRole('menu').getByTestId('ai-conversation-option');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText(oldTitle);
  await page.keyboard.press('ArrowDown');
  await expect(search).not.toBeFocused();
  await options.click();
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(oldTitle);

  // After a reload it is still named and marked, below the five newest.
  await page.reload();
  await openPanel(page);
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText(oldTitle);
  await page.getByTestId('ai-conversation-switcher').click();
  const marked = options.and(page.locator('[aria-current="true"]'));
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText(oldTitle);
  await expect(options).toHaveCount(6);

  // "Mehr anzeigen" brings the next five and leaves the menu open.
  await page.getByTestId('ai-conversation-more').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(options.filter({ hasText: suffix })).toHaveCount(7);
  await expect(marked).toHaveCount(1);

  // A title nobody has says so.
  await search.fill(`kein solcher chat ${suffix}`);
  await expect(page.getByTestId('ai-conversation-search-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('marks the open chat in the switcher', async ({ page, baseURL }) => {
    const origin = baseURL as string;
    // The chat `/help` starts is posted by the browser; `page.request` below
    // is not, so its conversation is recorded from the response it returns.
    page.on('response', (response) => {
      if (response.request().method() !== 'POST') return;
      if (new URL(response.url()).pathname !== '/api/ai/conversations') return;
      void response
        .json()
        .then((body: { conversation?: { id: string } }) => {
          if (body.conversation !== undefined) created.push(body.conversation.id);
        })
        .catch(() => undefined);
    });

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const title = `Handychat ${Date.now().toString(36)}`;
    const response = await page.request.post('/api/ai/conversations', {
      data: { workspaceId, title },
      headers: { origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    created.push(((await response.json()) as { conversation: { id: string } }).conversation.id);
    await page.reload();

    // `/help` is answered by the API itself; no model is asked.
    await expect(page.getByTestId('chat-start-input')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('chat-start-input').fill('/help ');
    await page.getByTestId('chat-start-send').tap();
    await expect(page.getByTestId('ai-command-answer')).toBeVisible({ timeout: 30_000 });

    // The chat just started is the marked one, the older one is not ...
    await page.getByTestId('ai-conversation-switcher').tap();
    const options = page.getByRole('menu').getByTestId('ai-conversation-option');
    const marked = options.and(page.locator('[aria-current="true"]'));
    await expect(marked).toHaveCount(1);
    await expect(marked).not.toContainText(title);

    // ... until the older one is chosen.
    await options.filter({ hasText: title }).tap();
    await expect(page.getByTestId('ai-conversation-switcher')).toContainText(title);
    await page.getByTestId('ai-conversation-switcher').tap();
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText(title);
  });
});
