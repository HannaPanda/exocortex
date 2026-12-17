/**
 * Content somebody else wrote stays content in the browser (issue #181, stage
 * 3a): a page's title, its text, a Markdown import, a comment and a public
 * link, each written with the textbook ways for markup to run, then opened in
 * Chromium as the person who would read it.
 *
 * What counts as running: a dialog, or the flag a payload sets, in any frame
 * of the page (src/browser.ts). What counts as inert beyond that: no script,
 * frame, handler attribute or `javascript:` address in the rendered surface.
 * The service-level half (the editor schema, the Markdown pipeline) is named
 * in src/coverage.mjs.
 */
import { randomBytes } from 'node:crypto';

import { expect, type Page, test } from '@playwright/test';

import {
  expectInertMarkup,
  useSession,
  watchForScript,
  XSS_HTML,
  XSS_TITLE,
  xssMarkdown,
} from '../src/browser';
import { fixtures } from '../src/fixtures';
import { expectStatus, labRequest, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });
const alpha = () => fixtures().workspaces.alpha;
const pageUrl = (id: string) => `/arbeitsbereich/${alpha()}/seite/${id}`;

async function createPage(title: string): Promise<string> {
  return expectStatus(
    await labRequest<{ id: string }>(owner(), 'POST', `/api/workspaces/${alpha()}/documents`, {
      body: { title },
    }),
    201,
  ).id;
}

async function writeMarkdown(id: string, markdown: string): Promise<void> {
  expectStatus(
    await labRequest(owner(), 'POST', `/api/documents/${id}/content`, {
      body: { markdown, mode: 'replace' },
    }),
    200,
    201,
  );
}

/** Opens a page of Alpha as its owner and waits until the editor shows `sentinel`. */
async function openAsOwner(page: Page, id: string, sentinel?: string): Promise<void> {
  await useSession(page.context(), fixtures().sessions.ownerA);
  await page.goto(pageUrl(id));
  const surface = page.getByTestId('editor-surface');
  await expect(surface).toBeVisible({ timeout: 30_000 });
  if (sentinel !== undefined) await expect(surface).toContainText(sentinel, { timeout: 30_000 });
}

const sentinelFor = (what: string) => `LABXSS-${what}-${randomBytes(3).toString('hex')}`;

test.describe.configure({ mode: 'serial' });

test('the watch sees markup that runs (the control for every case below)', async ({ page }) => {
  const watch = watchForScript(page);
  await page.setContent(`<p>control</p>${XSS_HTML[0]}`);
  await expect.poll(() => watch.ran()).not.toEqual([]);
});

test("a page's title is text in the title field, the tree and the tab", async ({ page }) => {
  const watch = watchForScript(page);
  const id = await createPage(XSS_TITLE);
  await openAsOwner(page, id);

  await expect(page.getByTestId('document-title')).toHaveValue(XSS_TITLE);
  await expect(page.getByTestId(`tree-item-${id}`)).toContainText('<img src=x', {
    timeout: 30_000,
  });
  await expectInertMarkup(page, `[data-testid="tree-item-${id}"]`);
  // Leave the page a moment to render what else shows the title.
  await page.waitForTimeout(1_000);
  expect(await watch.ran()).toEqual([]);
});

test("a page's text written through the API is inert in the editor", async ({ page }) => {
  const watch = watchForScript(page);
  const sentinel = sentinelFor('content');
  const id = await createPage(`XSS content ${sentinel}`);
  await writeMarkdown(id, xssMarkdown(sentinel));
  await openAsOwner(page, id, `${sentinel} paragraph.`);

  await expectInertMarkup(page, '[data-testid="editor-surface"]');
  // Every link the editor shows is clicked: an address that survived as a
  // link must not run when somebody follows it.
  for (const link of await page.getByTestId('editor-surface').locator('a[href]').all()) {
    await link.click({ modifiers: ['ControlOrMeta'], timeout: 5_000 }).catch(() => undefined);
  }
  await page.waitForTimeout(500);
  expect(await watch.ran()).toEqual([]);
});

test('a Markdown import is inert, its front matter title included', async ({ page }) => {
  const watch = watchForScript(page);
  const sentinel = sentinelFor('import');
  const markdown = `---\ntitle: '${XSS_TITLE.replaceAll("'", "''")}'\n---\n\n${xssMarkdown(sentinel)}`;
  const imported = expectStatus(
    await labRequest<{ document: { id: string; title: string } }>(
      owner(),
      'POST',
      `/api/workspaces/${alpha()}/import/markdown`,
      { body: { markdown } },
    ),
    200,
    201,
  );
  await openAsOwner(page, imported.document.id, `${sentinel} paragraph.`);

  await expect(page.getByTestId('document-title')).toHaveValue(imported.document.title);
  await expectInertMarkup(page, '[data-testid="editor-surface"]');
  expect(await watch.ran()).toEqual([]);
});

test('a comment is shown as text in the comments panel', async ({ page }) => {
  const watch = watchForScript(page);
  const sentinel = sentinelFor('comment');
  const id = await createPage(`XSS comment ${sentinel}`);
  const body = `${sentinel} ${XSS_HTML.join(' ')} [link](javascript:window.x=1)`;
  expectStatus(
    await labRequest(owner(), 'POST', `/api/documents/${id}/comments`, { body: { body } }),
    201,
  );
  await openAsOwner(page, id);
  await page.getByTestId('context-tab-comments').click();

  const thread = page.getByTestId('comment-thread').first();
  await expect(thread).toContainText(sentinel, { timeout: 30_000 });
  await expect(thread).toContainText('<img src=x');
  await expectInertMarkup(page, '[data-testid="comment-thread"]');
  expect(await watch.ran()).toEqual([]);
});

test('a page behind a public link is inert for an anonymous reader', async ({ browser }) => {
  const sentinel = sentinelFor('public');
  const id = await createPage(XSS_TITLE);
  await writeMarkdown(id, xssMarkdown(sentinel));
  const share = expectStatus(
    await labRequest<{ share: { token: string | null } }>(
      owner(),
      'POST',
      `/api/documents/${id}/shares`,
      { body: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY' } },
    ),
    201,
  ).share;
  if (share.token === null) throw new Error('The public link came back without a token');

  // A context of its own: nobody signed in, as a stranger with the link.
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const watch = watchForScript(page);
    await page.goto(`/freigabe/${share.token}`);
    await expect(page.locator('body')).toContainText(`${sentinel} paragraph.`, {
      timeout: 30_000,
    });
    await expect(page.locator('header h1')).toContainText('<img src=x');
    // The page's own markup: the title, the path and the rendered Markdown.
    await expectInertMarkup(page, 'header');
    await expectInertMarkup(page, 'article');
    for (const link of await page.locator('article a[href]').all()) {
      await link.click({ modifiers: ['ControlOrMeta'], timeout: 5_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(500);
    expect(await watch.ran()).toEqual([]);
  } finally {
    await context.close();
  }
});
