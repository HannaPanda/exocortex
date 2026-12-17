/**
 * Withdrawing a right takes effect on the next request (issue #181), and so
 * does ending a session: signing out or a locked account (ADR-131).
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
  userIdOf,
} from '../src/lab-http';
import { realtimeRefuses } from '../src/realtime';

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

/**
 * Everything a browser still holds for an ended session, sent again: the
 * whole cookie header the sign-in set, and the session token alone. Each
 * has to be refused on the next request, on every way in.
 */
async function expectEndedSession(signedIn: Principal, what: string): Promise<void> {
  if (signedIn.kind !== 'cookie') throw new Error('A session is a cookie');
  for (const [shape, principal] of [
    ['every cookie', signedIn],
    ['the session token', sessionTokenOnly(signedIn)],
  ] as const) {
    expectRefused(await labRequest(principal, 'GET', '/api/session'), `${what}: ${shape}`);
    expectRefused(
      await labRequest(principal, 'GET', '/api/workspaces'),
      `${what}: ${shape}, the workspace list`,
    );
    expectRefused(
      await labRequest(
        principal,
        'POST',
        `/api/documents/${fixtures().pages.alphaPrivate}/collaboration-ticket`,
      ),
      `${what}: ${shape}, a collaboration ticket`,
    );
    if (principal.kind === 'cookie') {
      expect(await realtimeRefuses(principal.cookie), `${what}: ${shape}, the socket`).toBe(true);
    }
  }
}

test('an ended session is refused at once', async () => {
  // A session of its own: the member's seeded one is used by the other specs.
  const fresh = await signIn('memberA');
  if (fresh.kind !== 'cookie') throw new Error('A session is a cookie');
  expect((await labRequest(fresh, 'GET', '/api/session')).status).toBe(200);
  expect(
    (
      await labRequest(
        fresh,
        'POST',
        `/api/documents/${fixtures().pages.alphaPrivate}/collaboration-ticket`,
      )
    ).status,
  ).toBeLessThan(300);
  expect(await realtimeRefuses(fresh.cookie), 'the socket before signing out').toBe(false);

  const out = await labRequest(fresh, 'POST', '/api/auth/sign-out', { body: {} });
  expect(out.status, out.text).toBe(200);
  // Sent again at once, as a client that ignored the sign-out would.
  await expectEndedSession(fresh, 'after signing out');
});

test("a locked account's session is refused at once (ADR-131)", async () => {
  // The leaver: removed from Alpha by `realtime.spec.ts`, relied on by nothing after it.
  const fresh = await signIn('leaverA');
  if (fresh.kind !== 'cookie') throw new Error('A session is a cookie');
  expect((await labRequest(fresh, 'GET', '/api/session')).status).toBe(200);
  expect((await labRequest(fresh, 'GET', '/api/workspaces')).status).toBe(200);

  const admin: Principal = { kind: 'cookie', cookie: fixtures().sessions.admin };
  const deletion = expectStatus(
    await labRequest<{ id: string }>(
      admin,
      'POST',
      `/api/admin/users/${userIdOf('leaverA')}/deletion`,
      {
        body: { immediate: false },
      },
    ),
    200,
    201,
  );
  try {
    await expectEndedSession(fresh, 'after the lock');
  } finally {
    // Taken back while nothing is deleted; the next seed switches the account on again.
    const cancelled = await labRequest(
      admin,
      'POST',
      `/api/admin/account-deletions/${deletion.id}/cancel`,
    );
    expect(cancelled.status, cancelled.text).toBeLessThan(300);
  }
});
