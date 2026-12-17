/**
 * What an open browser still reaches after its access ended (issue #181,
 * stage 3a): signing out in one tab ends the session in every other, and a
 * page grant withdrawn while the guest has the page open closes it there
 * (ADR-029). `revocation.spec.ts` and `realtime.spec.ts` ask the same of a
 * client that sends requests by hand; this is the tab a person left open.
 */
import { expect, type Page, test } from '@playwright/test';

import {
  browserSignIn,
  closesWithin,
  collaborationSocket,
  statusFromPage,
  useSession,
} from '../src/browser';
import { fixtures } from '../src/fixtures';
import { emailOf, expectStatus, labRequest, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });

async function freshPage(title: string): Promise<string> {
  return expectStatus(
    await labRequest<{ id: string }>(
      owner(),
      'POST',
      `/api/workspaces/${fixtures().workspaces.alpha}/documents`,
      { body: { title } },
    ),
    201,
  ).id;
}

/** Opens a page in the editor and returns once its collaboration socket is synced. */
async function openInEditor(page: Page, path: string) {
  const socket = collaborationSocket(page);
  await page.goto(path);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
  return socket;
}

test('signing out in one tab ends the session in the other', async ({ context }) => {
  // A session of its own: signing out must not end one the other specs use.
  await browserSignIn(context, 'memberA');
  const id = await freshPage('Open in two tabs');
  const path = `/arbeitsbereich/${fixtures().workspaces.alpha}/seite/${id}`;
  const first = await context.newPage();
  const second = await context.newPage();
  await openInEditor(first, path);
  const secondSocket = await openInEditor(second, path);
  expect(await statusFromPage(second, '/api/session')).toBe(200);

  await first.getByTestId('open-global-menu').click();
  await first.getByTestId('menu-sign-out').click();
  await first.waitForURL(/\/anmelden/, { timeout: 30_000 });

  // The other tab is still open on the page. Everything it asks for now is
  // refused, its open editing connection is ended, and reloading it leads
  // to the sign-in.
  expect(await statusFromPage(second, '/api/session')).toBe(401);
  expect(await statusFromPage(second, `/api/documents/${id}`)).toBe(401);
  expect(await statusFromPage(second, `/api/documents/${id}/collaboration-ticket`, 'POST')).toBe(
    401,
  );
  expect(await closesWithin(secondSocket, 20_000), 'the open editing connection').toBe(true);
  await second.reload();
  await second.waitForURL(/\/anmelden/, { timeout: 30_000 });
});

test('a page grant withdrawn while the guest reads the page closes it', async ({ context }) => {
  await useSession(context, fixtures().sessions.guest);
  const id = await freshPage('Granted, open, withdrawn');
  const share = expectStatus(
    await labRequest<{ share: { id: string } }>(owner(), 'POST', `/api/documents/${id}/shares`, {
      body: { kind: 'USER', email: emailOf('guest'), permission: 'READ', scope: 'SUBTREE' },
    }),
    201,
  ).share.id;

  const page = await context.newPage();
  const socket = await openInEditor(page, `/geteilt/${id}`);
  expect(await statusFromPage(page, `/api/documents/${id}`)).toBe(200);

  const revoked = await labRequest(owner(), 'DELETE', `/api/shares/${share}`);
  expect(revoked.status, revoked.text).toBeLessThan(300);

  expect(await closesWithin(socket, 20_000), 'the open editing connection').toBe(true);
  const after = await statusFromPage(page, `/api/documents/${id}`);
  expect([403, 404], `the page after the withdrawal answered ${after}`).toContain(after);
  await page.reload();
  await expect(page.getByTestId('editor-surface')).toHaveCount(0, { timeout: 30_000 });
});
