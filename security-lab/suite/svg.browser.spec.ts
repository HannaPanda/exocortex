/**
 * Regression #177 in a real browser (issue #181, stage 3a): an SVG with a
 * script in it, uploaded by a member, never runs under the application's
 * origin. `regressions.spec.ts` checks the headers; this opens the file the
 * ways a person would and asks Chromium what it made of it.
 */
import { expect, test } from '@playwright/test';

import { useSession, watchForScript, XSS_FLAG } from '../src/browser';
import { fixtures } from '../src/fixtures';
import { expectStatus, labRequest, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });

/** Sets the flag, the title and asks the API for the session, each if it can. */
const ACTIVE_SVG = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" onload="window.${XSS_FLAG}=1">`,
  `<script>window.${XSS_FLAG}=1;document.title='ran';fetch('/api/session')</script>`,
  '<rect width="8" height="8"/>',
  '</svg>',
].join('');

let files: { privateFile: string; publicFile: string; token: string };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const workspace = fixtures().workspaces.alpha;
  const page = expectStatus(
    await labRequest<{ id: string }>(owner(), 'POST', `/api/workspaces/${workspace}/documents`, {
      body: { title: 'SVG in the browser' },
    }),
    201,
  ).id;
  const upload = async (filename: string): Promise<string> => {
    const form = new FormData();
    form.append('documentId', page);
    form.append('file', new Blob([ACTIVE_SVG], { type: 'image/svg+xml' }), filename);
    return expectStatus(
      await labRequest<{ attachment: { id: string } }>(
        owner(),
        'POST',
        `/api/workspaces/${workspace}/attachments`,
        { rawBody: form },
      ),
      200,
      201,
    ).attachment.id;
  };
  const privateFile = await upload('active.svg');
  const publicFile = await upload('active-public.svg');
  const share = expectStatus(
    await labRequest<{ share: { token: string | null } }>(
      owner(),
      'POST',
      `/api/documents/${page}/shares`,
      { body: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY' } },
    ),
    201,
  ).share;
  if (share.token === null) throw new Error('The public link came back without a token');
  files = { privateFile, publicFile, token: share.token };
});

test('#177 an SVG opened from a public link is shown with its scripts off, in no origin', async ({
  page,
}) => {
  const watch = watchForScript(page);
  const sessionRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/session')) sessionRequests.push(request.url());
  });
  const response = await page.goto(`/api/share/${files.token}/attachments/${files.publicFile}`);
  expect(response?.status()).toBe(200);
  // The document exists and is the SVG, so the browser did render it ...
  await expect(page.locator('rect')).toHaveCount(1);
  // ... in an opaque origin: nothing of the application's is reachable from it.
  expect(await page.evaluate(() => (globalThis as { origin?: string }).origin)).toBe('null');
  await page.waitForTimeout(500);
  expect(await page.title()).not.toBe('ran');
  expect(sessionRequests).toEqual([]);
  expect(await watch.ran()).toEqual([]);
});

test('#177 an SVG opened from the download route is a download, never a page', async ({ page }) => {
  await useSession(page.context(), fixtures().sessions.ownerA);
  const watch = watchForScript(page);
  const download = page.waitForEvent('download');
  // Chromium reports a navigation that turned into a download as aborted.
  await page
    .goto(`/api/attachments/${files.privateFile}/download`)
    .catch((error: unknown) => expect(String(error)).toMatch(/Download is starting|ERR_ABORTED/));
  expect((await download).suggestedFilename()).toBe('active.svg');
  expect(await watch.ran()).toEqual([]);
});
