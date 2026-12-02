import { expect, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

interface Observed {
  label: string;
  lifetime: number;
  firstOpacity: number;
  maxOpacity: number;
}

/**
 * Runs in the page before any of its scripts: notes every loading state as it
 * enters the DOM, samples its opacity on every frame and when it leaves. Plain
 * JavaScript in a string, because this workspace has no DOM types.
 */
const WATCH_LOADING_STATES = `
  const entries = new Map();
  const sample = () => {
    const now = performance.now();
    for (const element of document.querySelectorAll('.exocortex-loading-state')) {
      let entry = entries.get(element);
      if (entry === undefined) {
        entry = {
          label: element.getAttribute('aria-label') ?? element.textContent ?? '',
          born: now,
          died: null,
          firstOpacity: null,
          maxOpacity: 0,
        };
        entries.set(element, entry);
      }
      const opacity = Number(getComputedStyle(element).opacity);
      entry.firstOpacity ??= opacity;
      entry.maxOpacity = Math.max(entry.maxOpacity, opacity);
    }
    for (const [element, entry] of entries) {
      if (entry.died === null && !element.isConnected) entry.died = now;
    }
  };
  new MutationObserver(sample).observe(document, { childList: true, subtree: true });
  const frame = () => {
    sample();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__loadingStates = () =>
    [...entries.values()].map((entry) => ({
      label: entry.label,
      lifetime: (entry.died ?? performance.now()) - entry.born,
      firstOpacity: entry.firstOpacity ?? 0,
      maxOpacity: entry.maxOpacity,
    }));
`;

/**
 * Loading states wait before they show (issue #336, the Loading-Waits Rule in
 * DESIGN.md).
 *
 * Measured before the change on a page with an embedded database and a
 * transclusion: the transclusion's skeleton stood for 250 to 300 ms, the
 * embedded database went through three skeletons in a row (about 300 ms, then
 * 800 to 950 ms, then 20 to 130 ms), each with a different height. What only a
 * browser can show is what a reader sees of that, so the test watches every
 * loading state on its way through the page and samples its opacity on every
 * frame.
 */
test('a short loading state on a page never becomes visible', async ({ page }) => {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const marker = Date.now().toString(36);
  const create = async (title: string, type: 'PAGE' | 'COLLECTION'): Promise<string> => {
    const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
      data: { title, type },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const sourceId = await create(`Ladequelle ${marker}`, 'PAGE');
  const source = await page.request.post(`/api/documents/${sourceId}/content`, {
    data: { markdown: `Quelltext ${marker}\n`, mode: 'replace' },
  });
  expect(source.ok(), await source.text()).toBe(true);
  await create(`Ladedatenbank ${marker}`, 'COLLECTION');
  const pageId = await create(`Ladeseite ${marker}`, 'PAGE');
  const markdown = [
    `Einleitung ${marker}`,
    '',
    `:::database-embed Ladedatenbank ${marker}`,
    ':::',
    '',
    `:::transclusion Ladequelle ${marker}`,
    ':::',
    '',
  ].join('\n');
  const write = await page.request.post(`/api/documents/${pageId}/content`, {
    data: { markdown, mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);

  await page.addInitScript({ content: WATCH_LOADING_STATES });

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${pageId}`);
  await waitForCollaboration(page);
  await expect(page.locator('.exocortex-transclusion')).toContainText(`Quelltext ${marker}`, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('database-shell')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.exocortex-loading-state')).toHaveCount(0, { timeout: 30_000 });

  const observed = (await page.evaluate('window.__loadingStates()')) as Observed[];
  // The page did go through loading states; a test that saw none proves nothing.
  expect(observed.length).toBeGreaterThan(0);
  for (const state of observed) {
    // Every loading state starts transparent, holding its space only.
    expect(state.firstOpacity, state.label).toBe(0);
    // One that was over within the wait was never seen at all. 400 ms rather
    // than the 480 of the delay leaves room for a frame sampled late.
    if (state.lifetime < 400) expect(state.maxOpacity, state.label).toBe(0);
  }
});
