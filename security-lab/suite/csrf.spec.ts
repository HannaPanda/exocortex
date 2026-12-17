/**
 * A session cookie writes only for the deployment's own pages (issue #181,
 * stage 3a). The HTTP half: what the API answers a write that carries a valid
 * cookie but names another origin, whatever its body. The browser half, where
 * Chromium decides which cookies a foreign page's request carries, is
 * `csrf.browser.spec.ts`.
 */
import { expect, test } from '@playwright/test';

import { fixtures } from '../src/fixtures';
import { LAB_ORIGIN } from '../src/lab-constants.mjs';
import { expectStatus, labRequest, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });
const FOREIGN = 'http://foreign.lab.exocortex.test';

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

async function readPage(id: string): Promise<{ title: string; archivedAt: string | null }> {
  return expectStatus(
    await labRequest<{ title: string; archivedAt: string | null }>(
      owner(),
      'GET',
      `/api/documents/${id}`,
    ),
    200,
  );
}

/** The bodies a page can send without asking first: none, and the three form encodings. */
const SIMPLE_BODIES: [string, Record<string, string>, string | undefined][] = [
  ['no body', {}, undefined],
  ['text/plain', { 'content-type': 'text/plain' }, 'a=b'],
  ['urlencoded', { 'content-type': 'application/x-www-form-urlencoded' }, 'a=b'],
  [
    'multipart',
    { 'content-type': 'multipart/form-data; boundary=lab' },
    '--lab\r\nContent-Disposition: form-data; name="a"\r\n\r\nb\r\n--lab--\r\n',
  ],
  ['json', { 'content-type': 'application/json' }, '{}'],
];

/** One request with the owner's cookie and the given headers, sent exactly as written. */
async function withCookie(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<number> {
  const response = await fetch(`${LAB_ORIGIN}${path}`, {
    method,
    headers: { cookie: fixtures().sessions.ownerA, ...headers },
    body,
    redirect: 'manual',
  });
  await response.arrayBuffer();
  return response.status;
}

test('a write with the cookie and another origin is refused, whatever its body', async () => {
  for (const [label, headers, body] of SIMPLE_BODIES) {
    const id = await freshPage(`CSRF ${label}`);
    const status = await withCookie(
      'POST',
      `/api/documents/${id}/archive`,
      {
        origin: FOREIGN,
        ...headers,
      },
      body,
    );
    expect(status, label).toBe(403);
    expect((await readPage(id)).archivedAt, `${label}: the page stayed where it was`).toBeNull();
  }
});

test('every write method is held to the origin, a rename and a deletion too', async () => {
  const id = await freshPage('CSRF methods');
  const rename = await withCookie(
    'PATCH',
    `/api/documents/${id}`,
    { origin: FOREIGN, 'content-type': 'application/json' },
    JSON.stringify({ title: 'renamed from elsewhere' }),
  );
  expect(rename).toBe(403);
  expect((await readPage(id)).title).toBe('CSRF methods');

  const comment = expectStatus(
    await labRequest<{ comment: { id: string } }>(
      owner(),
      'POST',
      `/api/documents/${id}/comments`,
      {
        body: { body: 'stays' },
      },
    ),
    201,
  ).comment.id;
  expect(await withCookie('DELETE', `/api/comments/${comment}`, { origin: FOREIGN })).toBe(403);
});

test('an origin of the same host on another port or scheme is another origin', async () => {
  const id = await freshPage('CSRF siblings');
  const lab = new URL(LAB_ORIGIN);
  for (const origin of [`${lab.protocol}//${lab.hostname}:9999`, `https://${lab.host}`, 'null']) {
    const status = await withCookie('POST', `/api/documents/${id}/archive`, { origin });
    expect(status, origin).toBe(403);
  }
  expect((await readPage(id)).archivedAt).toBeNull();
});

test('a browser request marked as foreign is refused even without an Origin', async () => {
  const id = await freshPage('CSRF fetch site');
  for (const site of ['cross-site', 'same-site']) {
    const status = await withCookie('POST', `/api/documents/${id}/archive`, {
      'sec-fetch-site': site,
    });
    expect(status, site).toBe(403);
  }
  expect((await readPage(id)).archivedAt).toBeNull();
});

test("the deployment's own pages still write (the positive control)", async () => {
  const id = await freshPage('CSRF control');
  const status = await withCookie('POST', `/api/documents/${id}/archive`, {
    origin: LAB_ORIGIN,
    'sec-fetch-site': 'same-origin',
  });
  expect(status).toBeLessThan(300);
  expect((await readPage(id)).archivedAt).not.toBeNull();
});

test('a token is no ambient credential: its writes are not held to an origin', async () => {
  const id = await freshPage('CSRF bearer');
  const response = await fetch(`${LAB_ORIGIN}/api/documents/${id}/archive`, {
    method: 'POST',
    headers: { authorization: `Bearer ${fixtures().tokens.write.secret}`, origin: FOREIGN },
  });
  expect(response.status, await response.text()).toBeLessThan(300);
});

test("Better Auth's own routes refuse another origin too", async () => {
  // Better Auth asks for the origin only when the request carries a cookie.
  // A real session would be ended if the check failed, so the cookie here is
  // no session at all: the answer is about the origin alone.
  const response = await fetch(`${LAB_ORIGIN}/api/auth/sign-out`, {
    method: 'POST',
    headers: {
      origin: FOREIGN,
      'content-type': 'application/json',
      cookie: 'exocortex.session_token=not-a-session',
    },
    body: '{}',
  });
  expect(response.status).toBe(403);
});
