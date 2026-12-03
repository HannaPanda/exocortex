import { expect, type Page, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * The start page's latest chats and "Demnächst fällig" (issue #353).
 *
 * The chat is written to with `/help`, which the API answers itself, so no
 * model is asked. The database, the chat and the preference are put back
 * however the test ended.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

const DAY_MS = 24 * 60 * 60 * 1000;
const cleanups: (() => Promise<unknown>)[] = [];

test.afterEach(async ({ request, baseURL }) => {
  const headers = { origin: baseURL as string };
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await request.patch('/api/me/preferences', { headers, data: { overviewUpcoming: true } });
});

async function workspaceHome(page: Page): Promise<string> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const match = /\/arbeitsbereich\/([a-z0-9]+)$/.exec(page.url());
  if (match?.[1] === undefined) throw new Error(`No workspace in ${page.url()}`);
  return match[1];
}

/** A database with a calendar view and one row tomorrow at 10:00 UTC. */
async function calendarWithRow(page: Page, baseURL: string): Promise<string> {
  const headers = { origin: baseURL };
  const databaseId = await createDatabase(page, `Fällig ${Date.now().toString(36)}`);
  cleanups.push(() => page.request.delete(`/api/documents/${databaseId}`, { headers }));
  await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
  const property = await page.request.post(`/api/documents/${databaseId}/properties`, {
    headers,
    data: { type: 'DATE', name: 'Termin', config: { includeTime: true } },
  });
  expect(property.ok(), await property.text()).toBe(true);
  const dateId = ((await property.json()) as { id: string }).id;
  const view = await page.request.post(`/api/documents/${databaseId}/views`, {
    headers,
    data: { type: 'CALENDAR', name: 'Kalender' },
  });
  expect(view.ok(), await view.text()).toBe(true);
  const viewId = ((await view.json()) as { id: string }).id;
  // The column a calendar plots is chosen on the view, as the browser does.
  const plotted = await page.request.patch(`/api/documents/${databaseId}/views/${viewId}`, {
    headers,
    data: { config: { datePropertyId: dateId } },
  });
  expect(plotted.ok(), await plotted.text()).toBe(true);

  const tomorrow = new Date(Date.now() + DAY_MS);
  tomorrow.setUTCHours(10, 0, 0, 0);
  const row = await page.request.post(`/api/documents/${databaseId}/rows`, {
    headers,
    data: {
      title: 'Zahnarzt',
      values: [{ propertyId: dateId, value: tomorrow.toISOString() }],
    },
  });
  expect(row.ok(), await row.text()).toBe(true);
  return ((await row.json()) as { document: { id: string } }).document.id;
}

test('lists what a calendar view has ahead and hides it on request', async ({ page, baseURL }) => {
  await workspaceHome(page);
  const rowId = await calendarWithRow(page, baseURL as string);

  await workspaceHome(page);
  const entry = page.getByTestId(`overview-upcoming-${rowId}`);
  await expect(entry).toBeVisible({ timeout: 30_000 });
  await expect(entry).toContainText('Zahnarzt');

  await page.getByTestId('overview-upcoming-hide').click();
  await expect(entry).toBeHidden({ timeout: 15_000 });
  const preferences = await page.request.get('/api/me/preferences');
  expect(((await preferences.json()) as { overviewUpcoming: boolean }).overviewUpcoming).toBe(
    false,
  );
  // The overview the agents read says so too, instead of an empty list.
  const workspaceId = /\/arbeitsbereich\/([a-z0-9]+)$/.exec(page.url())?.[1] ?? '';
  const overview = await page.request.get(`/api/workspaces/${workspaceId}/overview`);
  expect(((await overview.json()) as { upcoming: unknown }).upcoming).toEqual({
    enabled: false,
    entries: [],
  });
});

test('lists the latest chats and continues one in the panel', async ({ page, baseURL }) => {
  const headers = { origin: baseURL as string };
  const workspaceId = await workspaceHome(page);
  const created = await page.request.post('/api/ai/conversations', {
    headers,
    data: { workspaceId, documentId: null, title: `Startseiten-Chat ${Date.now().toString(36)}` },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  cleanups.push(() =>
    page.request.delete(`/api/ai/conversations/${conversation.id}/permanent`, { headers }),
  );
  // A command is answered without being stored, so the chat still has no
  // message: the start page leaves out a chat with nothing to return to.
  const posted = await page.request.post(`/api/ai/conversations/${conversation.id}/messages`, {
    headers,
    data: { content: '/help', documentId: null },
  });
  expect(posted.ok(), await posted.text()).toBe(true);
  const listed = page.waitForResponse((response) =>
    /\/api\/ai\/conversations\?/.test(response.url()),
  );
  await page.reload();
  await listed;
  await expect(page.getByTestId('overview-create-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`overview-chat-${conversation.id}`)).toHaveCount(0);

  // A real message would cost a model call, so the list answers as if this
  // chat held one; everything after the click is the real panel.
  await page.route(/\/api\/ai\/conversations\?/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      conversations: { id: string; messageCount: number }[];
    };
    for (const entry of body.conversations) {
      if (entry.id === conversation.id) entry.messageCount = 1;
    }
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  const row = page.getByTestId(`overview-chat-${conversation.id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toHaveAttribute('href', `/chats?fortsetzen=${conversation.id}`);
  await row.click();
  // Continued right here, because the chat stands on no page.
  await expect(page).toHaveURL(new RegExp(`/arbeitsbereich/${workspaceId}$`));
  await expect(page.getByTestId('ai-conversation-switcher')).toContainText('Startseiten-Chat', {
    timeout: 30_000,
  });
});
