import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test';

import { AI_RUN_FINISH_TIMEOUT_MS, AI_TEST_TIMEOUT_MS } from '../support/ai-run';
import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Deciding a proposal on its approval card (issue #398, ADR-119).
 *
 * The click path the report was about: the card used to offer "Antworten",
 * which settled the approval and left the proposal open. Now the card takes
 * it, turns it down, or opens it, and each of those is the changeset's own
 * decision. A throwaway workspace, so the approvals land in nobody's real
 * inbox; the proposals are made through the API as the signed-in person,
 * because a proposal is what an agent hands in and no agent is needed to
 * test what a person does with it.
 */

let workspaceId = '';

interface Proposal {
  marker: string;
  pageId: string;
  changesetId: string;
  attentionItemId: string;
}

async function withApi<T>(
  browser: Browser,
  origin: string,
  run: (api: APIRequestContext) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext({
    httpCredentials: BASIC_AUTH_CREDENTIALS,
    storageState: storageStatePath('johanna'),
  });
  try {
    return await run(context.request);
  } finally {
    await context.close();
  }
}

/** A page with numbered paragraphs, and a handed-in proposal changing the first `count`. */
async function propose(api: APIRequestContext, origin: string, count: number): Promise<Proposal> {
  const marker = `Vorschlag-${Date.now().toString(36)}-${count}`;
  const created = await api.post(`${origin}/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Seite ${marker}`, type: 'PAGE' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pageId = ((await created.json()) as { id: string }).id;
  const paragraphs = Array.from({ length: Math.max(count, 2) }, (_, i) => `Absatz ${i + 1}.`);
  const written = await api.post(`${origin}/api/documents/${pageId}/content`, {
    data: { markdown: paragraphs.join('\n\n'), mode: 'replace' },
  });
  expect(written.ok(), await written.text()).toBe(true);

  const patch = (i: number) => ({
    kind: 'patch',
    documentId: pageId,
    oldText: `Absatz ${i + 1}.`,
    newText: `Absatz ${i + 1} neu.`,
    replaceAll: false,
  });
  const draft = await api.post(`${origin}/api/workspaces/${workspaceId}/changesets`, {
    data: { title: marker, message: 'Zum Testen der Freigabe-Karte.', change: patch(0) },
  });
  expect(draft.ok(), await draft.text()).toBe(true);
  const changesetId = ((await draft.json()) as { changeset: { id: string } }).changeset.id;
  for (let i = 1; i < count; i += 1) {
    const added = await api.post(`${origin}/api/changesets/${changesetId}/changes`, {
      data: patch(i),
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const submitted = await api.post(`${origin}/api/changesets/${changesetId}/submit`, {
    data: {},
  });
  expect(submitted.ok(), await submitted.text()).toBe(true);
  const attentionItemId = ((await submitted.json()) as { changeset: { attentionItemId: string } })
    .changeset.attentionItemId;
  return { marker, pageId, changesetId, attentionItemId };
}

async function markdownOf(page: Page, pageId: string): Promise<string> {
  const response = await page.request.get(`/api/documents/${pageId}/export/markdown`);
  return ((await response.json()) as { markdown: string }).markdown;
}

async function changesetStatus(page: Page, changesetId: string): Promise<string> {
  const response = await page.request.get(`/api/changesets/${changesetId}`);
  return ((await response.json()) as { changeset: { status: string } }).changeset.status;
}

async function attentionStatus(page: Page, attentionItemId: string): Promise<string> {
  const response = await page.request.get(`/api/attention/${attentionItemId}`);
  return ((await response.json()) as { attentionItem: { status: string } }).attentionItem.status;
}

function cardOf(page: Page, marker: string) {
  return page.getByTestId('attention-item').filter({ hasText: marker });
}

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(async ({ browser, baseURL }) => {
  requireSeedCredentials();
  await withApi(browser, baseURL as string, async (api) => {
    const created = await api.post(`${baseURL}/api/workspaces`, {
      data: { name: `Freigaben ${Date.now().toString(36)}` },
    });
    expect(created.ok(), await created.text()).toBe(true);
    workspaceId = ((await created.json()) as { id: string }).id;
    recordWorkspace(workspaceId);
  });
});

test('takes the whole proposal with one click, after looking at it', async ({
  page,
  browser,
  baseURL,
}) => {
  const proposal = await withApi(browser, baseURL as string, (api) =>
    propose(api, baseURL as string, 2),
  );
  await page.goto('/wartet');
  const card = cardOf(page, proposal.marker);
  await expect(card).toBeVisible({ timeout: 30_000 });
  // No answer without a decision any more.
  await expect(card.getByTestId('attention-send')).toHaveCount(0);
  await expect(card.getByTestId('attention-changeset-progress')).toContainText(
    '2 Änderungen warten auf dich',
  );

  await card.getByTestId('attention-changeset-view').click();
  const changes = card.getByTestId('attention-changeset-changes');
  await expect(changes.getByTestId('changeset-change')).toHaveCount(2);
  await expect(changes).toContainText('Absatz 1 neu.');

  await card.getByTestId('attention-changeset-apply').click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  expect(await changesetStatus(page, proposal.changesetId)).toBe('applied');
  expect(await attentionStatus(page, proposal.attentionItemId)).toBe('resolved');
  const markdown = await markdownOf(page, proposal.pageId);
  expect(markdown).toContain('Absatz 1 neu.');
  expect(markdown).toContain('Absatz 2 neu.');
});

test('takes a part, says how far it is decided, and turns the rest down', async ({
  page,
  browser,
  baseURL,
}) => {
  const proposal = await withApi(browser, baseURL as string, (api) =>
    propose(api, baseURL as string, 3),
  );
  await page.goto('/wartet');
  const card = cardOf(page, proposal.marker);
  await expect(card).toBeVisible({ timeout: 30_000 });

  await card.getByTestId('attention-changeset-view').click();
  const boxes = card.getByTestId('changeset-change-checkbox');
  await expect(boxes).toHaveCount(3);
  await boxes.nth(1).click();
  await boxes.nth(2).click();
  const apply = card.getByTestId('attention-changeset-apply');
  await expect(apply).toHaveText('1 Änderung übernehmen');
  await apply.click();

  await expect(card.getByTestId('attention-changeset-progress')).toContainText(
    '1 von 3 übernommen · 2 offen',
    { timeout: 15_000 },
  );
  expect(await attentionStatus(page, proposal.attentionItemId)).toBe('open');

  await card.getByRole('button', { name: 'Notiz dazu' }).click();
  await card.getByTestId('attention-note').fill('Die anderen zwei lieber nicht.');
  await expect(card.getByTestId('attention-changeset-reject')).toHaveText('Ablehnen');
  await card.getByTestId('attention-changeset-reject').click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  expect(await changesetStatus(page, proposal.changesetId)).toBe('partially_applied');
  expect(await attentionStatus(page, proposal.attentionItemId)).toBe('resolved');

  // The settled card says the decision in the reader's words, not the run's account.
  await page.getByRole('button', { name: 'Erledigt', exact: true }).click();
  const settled = cardOf(page, proposal.marker);
  await expect(settled.getByTestId('attention-changeset-progress')).toContainText(
    '1 von 3 übernommen · 2 abgelehnt',
  );
  await expect(settled).not.toContainText('exo_changeset_get');
});

test('says a moved page before the click and gives the proposal back as stale', async ({
  page,
  browser,
  baseURL,
}) => {
  const proposal = await withApi(browser, baseURL as string, async (api) => {
    const made = await propose(api, baseURL as string, 1);
    const moved = await api.post(`${baseURL}/api/documents/${made.pageId}/content`, {
      data: { markdown: 'Jemand hat inzwischen weitergeschrieben.', mode: 'append' },
    });
    expect(moved.ok(), await moved.text()).toBe(true);
    return made;
  });
  await page.goto('/wartet');
  const card = cardOf(page, proposal.marker);
  await expect(card.getByTestId('attention-changeset-outdated')).toContainText(
    'Die Seite hat sich seit dem Vorschlag geändert',
    { timeout: 30_000 },
  );
  const giveBack = card.getByTestId('attention-changeset-apply');
  await expect(giveBack).toHaveText('Als veraltet zurückgeben');
  await giveBack.click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  expect(await changesetStatus(page, proposal.changesetId)).toBe('stale');
  expect(await markdownOf(page, proposal.pageId)).not.toContain('Absatz 1 neu.');
});

test('refuses an answer that decides nothing', async ({ page, browser, baseURL }) => {
  const proposal = await withApi(browser, baseURL as string, (api) =>
    propose(api, baseURL as string, 1),
  );
  const answered = await page.request.post(`/api/attention/${proposal.attentionItemId}/resolve`, {
    data: { note: 'Passt schon' },
  });
  expect(answered.status()).toBe(409);
  expect(await answered.text()).toContain('attention_changeset_undecided');
  expect(await attentionStatus(page, proposal.attentionItemId)).toBe('open');
  const rejected = await page.request.post(`/api/changesets/${proposal.changesetId}/reject`, {
    data: {},
  });
  expect(rejected.ok()).toBe(true);
});

/**
 * Issue #400: a chat run that hands a proposal in waits for the decision the
 * way it waits for an answer to its question (ADR-103). The run ends, the
 * card stands in the chat, and taking the proposal there goes into the chat
 * as the person's next message and starts the run that carries on, in every
 * tab the chat is open in (issue #345). One real model call each side.
 */
test('waits in the chat for its proposal and goes on with the decision', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS * 2);
  const marker = `Chatvorschlag ${Date.now().toString(36)}`;
  const pageId = await withApi(browser, baseURL as string, async (api) => {
    const mode = await api.patch(`${baseURL}/api/workspaces/${workspaceId}/settings`, {
      data: { 'ai.writeMode': 'propose' },
    });
    expect(mode.ok(), await mode.text()).toBe(true);
    const created = await api.post(`${baseURL}/api/workspaces/${workspaceId}/documents`, {
      data: { title: marker, type: 'PAGE' },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    const written = await api.post(`${baseURL}/api/documents/${id}/content`, {
      data: { markdown: 'Absatz 1.\n\nAbsatz 2.', mode: 'replace' },
    });
    expect(written.ok(), await written.text()).toBe(true);
    return id;
  });

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${pageId}`);
  await page.getByTestId('context-tab-ai').click();
  await page
    .getByTestId('ai-input')
    .fill(
      'Schlage mit exo_changeset_propose genau eine Änderung an dieser Seite vor (kind patch): ' +
        'ersetze den Text "Absatz 1." durch "Absatz 1 neu.". Reiche den Vorschlag gleich danach ' +
        'mit exo_changeset_submit ein und tu sonst nichts. Wenn ich entschieden habe, sag in ' +
        'einem Satz, was aus dem Vorschlag geworden ist.',
    );
  await page.getByTestId('ai-send').click();

  const waiting = page.getByTestId('conversation-checkpoints');
  await expect(waiting).toContainText('Vorschlag aus diesem Chat', {
    timeout: AI_RUN_FINISH_TIMEOUT_MS,
  });
  await expect(page.getByTestId('ai-run-activity')).toBeHidden({
    timeout: AI_RUN_FINISH_TIMEOUT_MS,
  });
  const card = waiting.getByTestId('attention-item');
  await expect(card.getByTestId('attention-changeset-apply')).toBeVisible();

  // The same chat in a second tab follows the run the decision starts.
  await page.evaluate((key) => {
    const current = sessionStorage.getItem(key);
    if (current !== null) localStorage.setItem(key, current);
  }, `exocortex.ai.conversation.${workspaceId}`);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByTestId('context-tab-ai').click();
  await expect(other.getByTestId('conversation-checkpoints')).toContainText(
    'Vorschlag aus diesem Chat',
    { timeout: 30_000 },
  );

  const answersBefore = await page.getByTestId('ai-answer').count();
  await card.getByTestId('attention-changeset-apply').click();
  await expect(waiting).toHaveCount(0, { timeout: 30_000 });
  expect(await markdownOf(page, pageId)).toContain('Absatz 1 neu.');
  for (const view of [page, other]) {
    await expect(view.getByTestId('ai-question').last()).toHaveText('Übernommen.', {
      timeout: 30_000,
    });
    await expect(view.getByTestId('ai-transcript')).toContainText(
      'Entscheidung über den Vorschlag',
    );
    await expect
      .poll(() => view.getByTestId('ai-answer').count(), { timeout: AI_RUN_FINISH_TIMEOUT_MS })
      .toBeGreaterThan(answersBefore);
    await expect(view.getByTestId('ai-run-activity')).toBeHidden({
      timeout: AI_RUN_FINISH_TIMEOUT_MS,
    });
  }
  await other.close();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('keeps the decision within the screen and opens the changes', async ({
    page,
    browser,
    baseURL,
  }) => {
    const proposal = await withApi(browser, baseURL as string, (api) =>
      propose(api, baseURL as string, 2),
    );
    await page.goto('/wartet');
    const card = cardOf(page, proposal.marker);
    await expect(card).toBeVisible({ timeout: 30_000 });
    for (const id of ['apply', 'reject', 'view']) {
      await expect(card.getByTestId(`attention-changeset-${id}`)).toBeInViewport();
    }
    await card.getByTestId('attention-changeset-view').tap();
    await expect(card.getByTestId('changeset-change')).toHaveCount(2);
    const overflow = await page.evaluate(() => {
      const root = (
        globalThis as unknown as {
          document: { documentElement: { scrollWidth: number; clientWidth: number } };
        }
      ).document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
    await card.getByTestId('attention-changeset-apply').tap();
    await expect(card).toHaveCount(0, { timeout: 15_000 });
    expect(await changesetStatus(page, proposal.changesetId)).toBe('applied');
  });
});
