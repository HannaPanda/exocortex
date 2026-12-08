import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #294: the browser's spell check in the page's text, its title and the
 * AI chat's input, told whether to check and in which language, from the
 * reader's setting. The underlining itself is the browser's and cannot be
 * asserted; what can is that every field carries the attributes it reads.
 */

test.use({ storageState: storageStatePath('johanna'), viewport: { width: 1280, height: 900 } });

test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  await request.patch('/api/me/preferences', {
    data: { spellcheck: true, spellcheckLanguage: null },
    headers: { origin: baseURL as string },
  });
  for (const id of created.splice(0)) {
    await request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

async function makePage(page: Page, workspaceId: string): Promise<string> {
  const made = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Rechtschreibung ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  created.push(id);
  return id;
}

async function openPage(page: Page): Promise<{ workspaceId: string; id: string }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const id = await makePage(page, workspaceId);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
  return { workspaceId, id };
}

interface FirstFrame {
  testId: string;
  spellcheck: string | null;
  /** The language the browser reads: the element's own, or the nearest ancestor's. */
  lang: string | null;
}

/**
 * Records each of the three fields as it is inserted, before any effect of
 * the page has run on it. Firefox picks the dictionary from the `lang` it
 * finds when the field is first edited, and a field that only gains its
 * attributes later is exactly what issue #364 asked about.
 */
const RECORD_FIRST_FRAMES = `(() => {
  const seen = new WeakSet();
  const frames = [];
  window.spellcheckFirstFrames = frames;
  const selector =
    '[data-testid="editor-surface"], [data-testid="document-title"], [data-testid="ai-input"]';
  const note = (element) => {
    if (seen.has(element)) return;
    seen.add(element);
    const owner = element.closest('[lang]');
    frames.push({
      testId: element.getAttribute('data-testid') ?? '',
      spellcheck: element.getAttribute('spellcheck'),
      lang: owner === null ? null : owner.getAttribute('lang'),
    });
  };
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(selector)) note(node);
        for (const inner of node.querySelectorAll(selector)) note(inner);
      }
    }
  }).observe(document, { childList: true, subtree: true });
})();`;

async function recordFirstFrames(page: Page): Promise<void> {
  await page.addInitScript({ content: RECORD_FIRST_FRAMES });
}

async function firstFrames(page: Page): Promise<FirstFrame[]> {
  return page.evaluate<FirstFrame[]>('window.spellcheckFirstFrames ?? []');
}

async function expectEveryFirstFrame(page: Page, lang: string): Promise<void> {
  const frames = await firstFrames(page);
  const seen = JSON.stringify(frames);
  for (const testId of ['editor-surface', 'document-title', 'ai-input']) {
    expect(frames.filter((frame) => frame.testId === testId).length, seen).toBeGreaterThan(0);
  }
  for (const frame of frames) {
    expect(frame.spellcheck, seen).toBe('true');
    expect(frame.lang, seen).not.toBeNull();
    if (frame.testId === 'editor-surface') expect(frame.lang, seen).toBe(lang);
  }
}

test('checks in the interface language until the reader chooses another', async ({ page }) => {
  await openPage(page);
  const lang = await page.locator('html').getAttribute('lang');
  const surface = page.getByTestId('editor-surface');
  await expect(surface).toHaveAttribute('spellcheck', 'true');
  await expect(surface).toHaveAttribute('lang', lang ?? 'de');
  await expect(page.getByTestId('document-title')).toHaveAttribute('spellcheck', 'true');
  await page.getByTestId('context-tab-ai').click();
  await expect(page.getByTestId('ai-input')).toHaveAttribute('lang', lang ?? 'de');
});

test('takes the language and the switch from the editor settings', async ({ page }) => {
  await openPage(page);
  const pageUrl = page.url();
  await page.goto(`${pageUrl}?einstellungen=editor`);
  await page.getByTestId('spellcheck-language').click();
  await page.getByRole('option', { name: 'Deutsch (Schweiz)' }).click();
  await expect
    .poll(async () => (await page.request.get('/api/me/preferences')).json())
    .toMatchObject({ spellcheck: true, spellcheckLanguage: 'de-CH' });
  await page.getByTestId('spellcheck-setting').click();
  await expect
    .poll(async () => (await page.request.get('/api/me/preferences')).json())
    .toMatchObject({ spellcheck: false });
  await expect(page.getByTestId('spellcheck-language')).toBeDisabled();
  await page.keyboard.press('Escape');

  const surface = page.getByTestId('editor-surface');
  await expect(surface).toHaveAttribute('lang', 'de-CH');
  await expect(surface).toHaveAttribute('spellcheck', 'false');
  await expect(page.getByTestId('document-title')).toHaveAttribute('spellcheck', 'false');
  await expect(page.getByTestId('document-title')).toHaveAttribute('lang', 'de-CH');
});

test('carries both attributes from the first frame, after a reload and a page switch', async ({
  page,
  baseURL,
}) => {
  // A language that is not the interface's, so an attribute that only
  // arrives after the first frame shows as the interface language.
  const chosen = await page.request.patch('/api/me/preferences', {
    data: { spellcheck: true, spellcheckLanguage: 'de-CH' },
    headers: { origin: baseURL as string },
  });
  expect(chosen.ok(), await chosen.text()).toBe(true);
  await recordFirstFrames(page);
  const { workspaceId } = await openPage(page);
  await page.getByTestId('context-tab-ai').click();
  await expect(page.getByTestId('ai-input')).toBeVisible();
  await expectEveryFirstFrame(page, 'de-CH');

  await page.reload();
  await waitForCollaboration(page);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-input')).toBeVisible();
  await expectEveryFirstFrame(page, 'de-CH');

  // Switching pages in the tree keeps the document: the new page's fields
  // are recorded beside the old ones and have to start right as well.
  const next = await makePage(page, workspaceId);
  await page.locator(`[data-tree-item="${next}"] a`).first().click();
  await page.waitForURL(new RegExp(`/seite/${next}`));
  await waitForCollaboration(page);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
  await expectEveryFirstFrame(page, 'de-CH');
  for (const testId of ['editor-surface', 'document-title', 'ai-input']) {
    await expect(page.getByTestId(testId)).toHaveAttribute('spellcheck', 'true');
    await expect(page.getByTestId(testId)).toHaveAttribute('lang', 'de-CH');
  }
});
