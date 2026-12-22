import { expect, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Commands in the chat field: a rule page is one of them (issue #458), and
 * the field completes a command and its argument (issue #459). Nothing here
 * reaches a model: only `/help` is sent.
 */
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const conversations: string[] = [];
const pages: string[] = [];

test.afterEach(async ({ page, baseURL }) => {
  const headers = { origin: baseURL ?? '' };
  for (const id of conversations.splice(0)) {
    await page.request.delete(`/api/ai/conversations/${id}`, { headers });
  }
  for (const id of pages.splice(0)) {
    await page.request.post(`/api/documents/${id}/archive`, { headers });
  }
});

test('a rule page is a command, completed in grey, and its line stays while typing', async ({
  page,
  baseURL,
}) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const headers = { origin: baseURL ?? '' };
  const marker = Date.now().toString(36);
  const name = `zz${marker}-regel`;
  const made = await page.request.post(`/api/workspaces/${workspaceIdFrom(page)}/documents`, {
    headers,
    data: { title: `ZZ${marker} Regel`, parentId: null },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  pages.push(id);
  const ruled = await page.request.patch(`/api/documents/${id}`, {
    headers,
    data: { aiRuleMode: 'on_demand', aiRuleTrigger: 'Nur in diesem Test' },
  });
  expect(ruled.ok(), await ruled.text()).toBe(true);

  const field = page.getByTestId('chat-start-input');
  const ghost = page.getByTestId('composer-ghost');
  const options = page.getByTestId('command-hint').getByRole('option');

  await field.click();
  await page.keyboard.type(`/zz${marker}`);
  await expect(options).toHaveCount(1, { timeout: 15_000 });
  await expect(options.first()).toContainText('Nur in diesem Test');
  await expect(ghost).toContainText('-regel');
  await page.keyboard.press('ArrowRight');
  await expect(field).toHaveValue(`/${name} `);
  // Behind the space the line saying what the command is stays.
  await page.keyboard.type('Linsensuppe');
  await expect(page.getByTestId('command-hint-line')).toContainText(`/${name}`);
  await expect(options).toHaveCount(0);

  // The page itself says what it answers to.
  const listed = await page.request.get(`/api/workspaces/${workspaceIdFrom(page)}/ai-rules`);
  const { rules } = (await listed.json()) as {
    rules: { documentId: string; command: string | null }[];
  };
  expect(rules.find((rule) => rule.documentId === id)?.command).toBe(name);

  // Without a description the page is called by its command only (issue #461).
  const only = await page.request.patch(`/api/documents/${id}`, {
    headers,
    data: { aiRuleMode: 'on_demand', aiRuleTrigger: null },
  });
  expect(only.ok(), await only.text()).toBe(true);
  const nameless = await page.request.patch(`/api/documents/${id}`, {
    headers,
    data: { title: '!!!', aiRuleMode: 'on_demand', aiRuleTrigger: null },
  });
  expect(nameless.status()).toBe(400);
  await page.request.patch(`/api/documents/${id}`, {
    headers,
    data: { aiRuleTrigger: 'Nur in diesem Test' },
  });

  // An argument with known values: grey rest, Tab, and the arrows elsewhere.
  await field.fill('');
  await page.keyboard.type('/think l');
  await expect(ghost).toContainText('ow');
  await page.keyboard.press('ArrowLeft');
  await expect(field).toHaveValue('/think l');
  await page.keyboard.press('Tab');
  await expect(field).toHaveValue('/think low');

  // `/help` completes the names of the others and explains the one asked for.
  await field.fill('');
  await page.keyboard.type(`/help zz${marker}`);
  await page.keyboard.press('Tab');
  await expect(field).toHaveValue(`/help ${name}`);
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/ai/conversations',
  );
  await page.keyboard.press('Enter');
  const body = (await (await created).json()) as { conversation: { id: string } };
  conversations.push(body.conversation.id);
  const answer = page.getByTestId('ai-command-answer');
  await expect(answer).toContainText('Nur in diesem Test', { timeout: 30_000 });
  await expect(answer).not.toContainText('/clear');
});
