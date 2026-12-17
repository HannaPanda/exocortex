/**
 * Withdrawing a right takes effect on the next request (issue #181).
 *
 * Each case makes its own thing to withdraw, so nothing the other specs rely
 * on is taken away. The open-connection half of the same question is
 * `realtime.spec.ts`.
 */
import { expect, test } from '@playwright/test';

import { expectRefused } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import {
  emailOf,
  expectStatus,
  labRequest,
  type Principal,
  sessionTokenOnly,
  signIn,
} from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });
const guest = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.guest });

async function freshPage(title: string): Promise<string> {
  return expectStatus(
    await labRequest<{ id: string }>(
      owner(),
      'POST',
      `/api/workspaces/${fixtures().workspaces.alpha}/documents`,
      {
        body: { title },
      },
    ),
    201,
  ).id;
}

test('a withdrawn page grant stops reading the page', async () => {
  const page = await freshPage('Granted, then withdrawn');
  const share = expectStatus(
    await labRequest<{ share: { id: string } }>(owner(), 'POST', `/api/documents/${page}/shares`, {
      body: { kind: 'USER', email: emailOf('guest'), permission: 'READ', scope: 'SUBTREE' },
    }),
    201,
  ).share.id;
  expect((await labRequest(guest(), 'GET', `/api/documents/${page}`)).status).toBe(200);

  const revoked = await labRequest(owner(), 'DELETE', `/api/shares/${share}`);
  expect(revoked.status, revoked.text).toBeLessThan(300);
  expectRefused(
    await labRequest(guest(), 'GET', `/api/documents/${page}`),
    'the page after the withdrawal',
  );
});

test('a withdrawn public link stops answering', async () => {
  const page = await freshPage('Linked, then withdrawn');
  const share = expectStatus(
    await labRequest<{ share: { id: string; token: string | null } }>(
      owner(),
      'POST',
      `/api/documents/${page}/shares`,
      {
        body: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY' },
      },
    ),
    201,
  ).share;
  const anonymous: Principal = { kind: 'anonymous' };
  expect((await labRequest(anonymous, 'GET', `/api/share/${share.token}`)).status).toBe(200);

  const revoked = await labRequest(owner(), 'DELETE', `/api/shares/${share.id}`);
  expect(revoked.status, revoked.text).toBeLessThan(300);
  expectRefused(
    await labRequest(anonymous, 'GET', `/api/share/${share.token}`),
    'the link after the withdrawal',
  );
});

test('a revoked API token stops working', async () => {
  const created = expectStatus(
    await labRequest<{ token: { id: string }; secret: string }>(
      owner(),
      'POST',
      '/api/me/api-tokens',
      {
        body: { name: 'revoked by the lab', scopes: ['read'] },
      },
    ),
    201,
  );
  const bearer: Principal = { kind: 'bearer', token: created.secret };
  const page = fixtures().pages.alphaPrivate;
  expect((await labRequest(bearer, 'GET', `/api/documents/${page}`)).status).toBe(200);

  const revoked = await labRequest(owner(), 'DELETE', `/api/me/api-tokens/${created.token.id}`);
  expect(revoked.status, revoked.text).toBe(200);
  expect((await labRequest(bearer, 'GET', `/api/documents/${page}`)).status).toBe(401);
});

test('a signed-out session token stops working', async () => {
  // A session of its own: the member's seeded one is used by the other specs.
  const fresh = await signIn('memberA');
  const token = sessionTokenOnly(fresh);
  expect((await labRequest(token, 'GET', '/api/session')).status).toBe(200);

  const out = await labRequest(fresh, 'POST', '/api/auth/sign-out', { body: {} });
  expect(out.status, out.text).toBe(200);
  // The session token sent again, as a client that ignored the sign-out would.
  expectRefused(await labRequest(token, 'GET', '/api/session'), 'the session after signing out');
  expectRefused(
    await labRequest(token, 'GET', `/api/workspaces/${fixtures().workspaces.alpha}/documents/tree`),
    'a workspace read after signing out',
  );
});
