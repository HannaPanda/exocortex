/**
 * A page of another origin cannot act with the reader's session (issue #181,
 * stage 3a), decided by Chromium itself: which cookies a form or a fetch from
 * a foreign page carries, which answers that page may read, and what the API
 * does with what arrives.
 *
 * The foreign pages are never servers. `page.route` answers their address
 * from inside the browser, so the only real requests go to the lab. Two kinds:
 * another site (`SameSite=Lax` keeps the cookie off), and another origin of
 * the same site, a port beside the lab's (the cookie travels, and the API has
 * to refuse it). The HTTP half is `csrf.spec.ts`.
 */
import { expect, type Page, test } from '@playwright/test';

import { useSession } from '../src/browser';
import { fixtures } from '../src/fixtures';
import { LAB_ORIGIN } from '../src/lab-constants.mjs';
import { expectStatus, labRequest, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });

const lab = new URL(LAB_ORIGIN);
/** Another site: a name under the reserved `.test` domain, never resolved. */
const OTHER_SITE = 'http://elsewhere.test';
/** The same site on another port: the cookie goes along, the origin differs. */
const SAME_SITE = `${lab.protocol}//${lab.hostname}:9999`;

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

async function isArchived(id: string): Promise<boolean> {
  const page = expectStatus(
    await labRequest<{ archivedAt: string | null }>(owner(), 'GET', `/api/documents/${id}`),
    200,
  );
  return page.archivedAt !== null;
}

/** Serves `html` at `origin` from inside the browser and opens it. */
async function openForeignPage(page: Page, origin: string, html: string): Promise<void> {
  await page.route(`${origin}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: html }),
  );
  await page.goto(`${origin}/lab`);
}

/** A form that posts itself to `action` as soon as it is parsed. */
const selfSubmittingForm = (action: string, enctype: string) =>
  `<form id="f" method="POST" enctype="${enctype}" action="${action}">` +
  '<input name="a" value="b"></form>' +
  "<script>document.getElementById('f').submit()</script>";

const ENCTYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

test.beforeEach(async ({ context }) => {
  await useSession(context, fixtures().sessions.ownerA);
});

for (const [kind, origin, expected] of [
  ['another site', OTHER_SITE, 401],
  ['another origin of the same site', SAME_SITE, 403],
] as const) {
  test(`a form on ${kind} changes nothing`, async ({ page }) => {
    for (const enctype of ENCTYPES) {
      const id = await freshPage(`CSRF form ${kind} ${enctype}`);
      const answered = page.waitForResponse((response) => response.url().endsWith('/archive'));
      await openForeignPage(
        page,
        origin,
        selfSubmittingForm(`${LAB_ORIGIN}/api/documents/${id}/archive`, enctype),
      );
      expect((await answered).status(), enctype).toBe(expected);
      expect(await isArchived(id), `${enctype}: the page was archived`).toBe(false);
      await page.unrouteAll();
    }
  });

  test(`a fetch from ${kind} neither writes nor reads`, async ({ page }) => {
    const id = await freshPage(`CSRF fetch ${kind}`);
    await openForeignPage(page, origin, '<p>lab</p>');
    const outcome = await page.evaluate(
      async ({ target, read }) => {
        const results: string[] = [];
        // A write the page sends without asking first: the answer is opaque
        // to it, so what counts is what the server did.
        await fetch(target, { method: 'POST', mode: 'no-cors', credentials: 'include' }).catch(
          () => undefined,
        );
        // A read with the cookie: CORS has to keep the answer from the page.
        try {
          const response = await fetch(read, { credentials: 'include' });
          results.push(`read ${response.status}`);
        } catch {
          results.push('read refused');
        }
        return results;
      },
      { target: `${LAB_ORIGIN}/api/documents/${id}/archive`, read: `${LAB_ORIGIN}/api/workspaces` },
    );
    expect(outcome).toEqual(['read refused']);
    expect(await isArchived(id)).toBe(false);
  });
}

test("the application's own page still writes (the positive control)", async ({ page }) => {
  const id = await freshPage('CSRF browser control');
  await page.goto(`/arbeitsbereich/${fixtures().workspaces.alpha}/seite/${id}`);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 30_000 });
  const status = await page.evaluate(
    async (target) => (await fetch(target, { method: 'POST', credentials: 'include' })).status,
    `/api/documents/${id}/archive`,
  );
  expect(status).toBeLessThan(300);
  expect(await isArchived(id)).toBe(true);
});
