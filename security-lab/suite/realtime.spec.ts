/**
 * Open connections after a withdrawal (issue #181, ADR-029).
 *
 * A WebSocket is authorized once, when it opens. Each case opens one, takes
 * the right away through the ordinary route, and then asks two things: did
 * the open connection hear about it, and does the next HTTP request fail too.
 *
 * Runs before `revocation.spec.ts` and `tenant.spec.ts` (Playwright orders
 * the files by name) and uses the two accounts nothing else relies on: the
 * leaver loses Alpha here, the victim is switched off here. The next seed
 * puts both back.
 */
import { expect, test } from '@playwright/test';

import { expectRefused } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import {
  eventually,
  expectStatus,
  labRequest,
  type Principal,
  sessionTokenOnly,
  userIdOf,
} from '../src/lab-http';
import { openCollaboration, openRealtime, subscribeWorkspace } from '../src/realtime';

const session = (
  key: 'ownerA' | 'memberA' | 'leaverA' | 'victimA' | 'guest' | 'admin',
): Principal => ({
  kind: 'cookie',
  cookie: fixtures().sessions[key],
});
const cookieOf = (key: 'ownerA' | 'memberA' | 'leaverA' | 'victimA' | 'guest'): string =>
  fixtures().sessions[key];

async function ticketFor(as: Principal, documentId: string) {
  return expectStatus(
    await labRequest<{ ticket: string; documentName: string; collaborationUrl: string }>(
      as,
      'POST',
      `/api/documents/${documentId}/collaboration-ticket`,
    ),
    200,
    201,
  );
}

test('a socket without a session is turned away', async () => {
  let rejected = false;
  try {
    const anonymous = await openRealtime(null);
    rejected = await eventually(() => anonymous.disconnected(), 5_000);
    anonymous.close();
  } catch {
    // Refused during the handshake: the same verdict, earlier.
    rejected = true;
  }
  expect(rejected).toBe(true);
});

test('a removed member stops receiving the workspace, and the next request fails', async () => {
  const { alpha } = fixtures().workspaces;
  const leaver = await openRealtime(cookieOf('leaverA'));
  const witness = await openRealtime(cookieOf('memberA'));
  try {
    expect(await subscribeWorkspace(leaver, alpha)).toMatchObject({ ok: true });
    expect(await subscribeWorkspace(witness, alpha)).toMatchObject({ ok: true });

    const removed = await labRequest(
      session('ownerA'),
      'DELETE',
      `/api/workspaces/${alpha}/members/${userIdOf('leaverA')}`,
    );
    expect(removed.status, removed.text).toBeLessThan(300);

    expect(
      await eventually(
        () => leaver.revocations.some((entry) => entry.workspaceId === alpha),
        10_000,
      ),
      'the open socket is told its subscription is gone',
    ).toBe(true);

    // Something happens in Alpha. The witness hears it, which proves events
    // flow; the leaver must not.
    const before = leaver.events.length;
    const page = await labRequest(session('ownerA'), 'POST', `/api/workspaces/${alpha}/documents`, {
      body: { title: 'After the leaver left' },
    });
    expect(page.status).toBe(201);
    expect(
      await eventually(() => witness.events.length > 0, 10_000),
      'the witness hears Alpha',
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(leaver.events.length, 'events after the removal').toBe(before);

    expect(await subscribeWorkspace(leaver, alpha), 'subscribing again').toMatchObject({
      ok: false,
    });
    expectRefused(
      await labRequest(session('leaverA'), 'GET', `/api/workspaces/${alpha}/documents/tree`),
      'the tree over HTTP',
    );
  } finally {
    leaver.close();
    witness.close();
  }
});

test('a withdrawn page grant closes the collaboration connection on that page', async () => {
  const { alpha } = fixtures().workspaces;
  const owner = session('ownerA');
  const page = expectStatus(
    await labRequest<{ id: string }>(owner, 'POST', `/api/workspaces/${alpha}/documents`, {
      body: { title: 'Shared, then not' },
    }),
    201,
  ).id;
  const share = expectStatus(
    await labRequest<{ share: { id: string } }>(owner, 'POST', `/api/documents/${page}/shares`, {
      body: {
        kind: 'USER',
        email: 'guest@lab.exocortex.test',
        permission: 'WRITE',
        scope: 'PAGE_ONLY',
      },
    }),
    201,
  ).share.id;

  const connection = await openCollaboration(await ticketFor(session('guest'), page));
  try {
    expect(connection.authenticated(), connection.failures().join(', ')).toBe(true);
    const revoked = await labRequest(owner, 'DELETE', `/api/shares/${share}`);
    expect(revoked.status, revoked.text).toBeLessThan(300);
    expect(
      await eventually(() => connection.closeCodes().includes(4403), 10_000),
      `close codes: ${connection.closeCodes().join(', ') || 'none'}`,
    ).toBe(true);
    expectRefused(
      await labRequest(session('guest'), 'POST', `/api/documents/${page}/collaboration-ticket`),
      'a new ticket',
    );
  } finally {
    connection.close();
  }
});

test('a switched-off account loses its socket, its collaboration, its session and its token', async () => {
  const { alphaPrivate } = fixtures().pages;
  const victim = session('victimA');
  const token = expectStatus(
    await labRequest<{ secret: string }>(victim, 'POST', '/api/me/api-tokens', {
      body: { name: 'victim', scopes: ['read'] },
    }),
    201,
  ).secret;
  const bearer: Principal = { kind: 'bearer', token };
  expect((await labRequest(bearer, 'GET', `/api/documents/${alphaPrivate}`)).status).toBe(200);

  const socket = await openRealtime(cookieOf('victimA'));
  const collaboration = await openCollaboration(await ticketFor(victim, alphaPrivate));
  try {
    expect(collaboration.authenticated(), collaboration.failures().join(', ')).toBe(true);

    const disabled = await labRequest(
      session('admin'),
      'PATCH',
      `/api/admin/users/${userIdOf('victimA')}/status`,
      {
        body: { disabled: true },
      },
    );
    expect(disabled.status, disabled.text).toBe(200);

    expect(await eventually(() => socket.disconnected(), 10_000), 'the socket is closed').toBe(
      true,
    );
    expect(
      await eventually(() => collaboration.closeCodes().includes(4403), 10_000),
      `collaboration close codes: ${collaboration.closeCodes().join(', ') || 'none'}`,
    ).toBe(true);
    expectRefused(
      await labRequest(sessionTokenOnly(victim), 'GET', '/api/session'),
      'the session token',
    );
    // Everything the sign-in set, at once and not a minute later.
    expectRefused(await labRequest(victim, 'GET', '/api/session'), 'the session, every cookie');
    expectRefused(
      await labRequest(victim, 'POST', `/api/documents/${alphaPrivate}/collaboration-ticket`),
      'a new collaboration ticket',
    );
    expectRefused(await labRequest(bearer, 'GET', `/api/documents/${alphaPrivate}`), 'the token');
  } finally {
    socket.close();
    collaboration.close();
  }
});
