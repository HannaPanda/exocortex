import { type Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { type ApplicationEvent, type AuthorizationRevocation } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { type AuthService } from '../auth/auth.service';

import { RealtimeGateway } from './realtime.gateway';

/**
 * The handshake and the first message race each other.
 *
 * Socket.IO delivers messages without waiting for an asynchronous
 * `handleConnection`, so a `workspace.subscribe` can arrive while the session
 * is still being verified. It used to be answered `unauthenticated` on a socket
 * that then stayed open and connected: nothing retried, and that browser
 * received no workspace event again until it was reloaded.
 */

const logger = createLogger({ name: 'realtime-gateway-test', level: 'silent' });

/** A promise plus the handles to settle it later. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function createSocket(id = 'socket-1'): Socket {
  return {
    id,
    data: {},
    handshake: { headers: {} },
    join: vi.fn(async () => undefined),
    leave: vi.fn(async () => undefined),
    emit: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as Socket;
}

function createGateway(
  verifySession: () => Promise<{ userId: string } | null>,
  access: Partial<WorkspaceAccessService> = {},
): RealtimeGateway {
  const auth = { verifySession } as unknown as AuthService;
  const accessService = {
    findMembershipRole: async () => 'MEMBER',
    findDisabledUserIds: async () => new Set<string>(),
    ...access,
  } as unknown as WorkspaceAccessService;
  const env = { REDIS_URL: 'redis://127.0.0.1:6379' } as ApiEnv;
  return new RealtimeGateway(auth, accessService, logger, env);
}

/** Reaches the private handler the Redis subscription calls. */
function revoke(gateway: RealtimeGateway, revocation: AuthorizationRevocation): void {
  (
    gateway as unknown as { applyRevocation: (input: AuthorizationRevocation) => void }
  ).applyRevocation(revocation);
}

function revocation(overrides: Partial<AuthorizationRevocation>): AuthorizationRevocation {
  return {
    userId: 'user-1',
    workspaceId: 'workspace-1',
    reason: 'workspace_membership_removed',
    emittedAt: new Date().toISOString(),
    correlationId: 'test',
    ...overrides,
  };
}

describe('RealtimeGateway', () => {
  /**
   * Issue #434: signing one app out names its credential. The person's
   * browser tabs were not opened with it and stay connected; a connection
   * that was opened with it ends.
   */
  it('ends only the connection opened with a revoked app credential', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const browser = createSocket('browser');
    const app = createSocket('app');
    await gateway.handleConnection(browser);
    await gateway.handleConnection(app);
    (app.data as { credentialId?: string }).credentialId = 'app:device-1';

    revoke(
      gateway,
      revocation({
        workspaceId: null,
        reason: 'app_device_revoked',
        credentialId: 'app:device-1',
      }),
    );

    expect(browser.disconnect).not.toHaveBeenCalled();
    expect(app.disconnect).toHaveBeenCalledWith(true);
  });

  it('leaves every browser socket alone when another app is revoked', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const browser = createSocket('browser');
    await gateway.handleConnection(browser);

    revoke(
      gateway,
      revocation({ workspaceId: null, reason: 'app_device_revoked', credentialId: 'app:x' }),
    );

    expect(browser.disconnect).not.toHaveBeenCalled();
    expect(browser.emit).not.toHaveBeenCalled();
  });

  it('lets a subscription that overtook the handshake wait for it', async () => {
    const session = deferred<{ userId: string } | null>();
    const gateway = createGateway(() => session.promise);
    const client = createSocket();

    // The connection handler is still verifying when the message arrives.
    const connection = gateway.handleConnection(client);
    const subscription = gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });

    session.resolve({ userId: 'user-1' });
    await connection;

    expect(await subscription).toEqual({ ok: true, room: 'workspace:workspace-1' });
  });

  it('still refuses a socket that carries no session', async () => {
    const gateway = createGateway(async () => null);
    const client = createSocket();

    await gateway.handleConnection(client);

    expect(await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' })).toEqual({
      ok: false,
      code: 'unauthenticated',
      message: 'Socket is not authenticated',
    });
  });

  it('refuses rather than throws when session verification fails', async () => {
    const gateway = createGateway(async () => {
      throw new Error('database unreachable');
    });
    const client = createSocket();

    await expect(gateway.handleConnection(client)).rejects.toThrow('database unreachable');

    expect(await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' })).toEqual({
      ok: false,
      code: 'unauthenticated',
      message: 'Socket is not authenticated',
    });
  });

  /**
   * Issue #62: a workspace room used to outlive the membership behind it.
   *
   * The socket itself survives -- the other workspaces on it have nothing to do
   * with this change -- and the browser is told, so it can ask again and be
   * authorized from scratch.
   */
  it('takes a revoked socket out of the workspace room and says so', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const client = createSocket();
    await gateway.handleConnection(client);
    await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });

    revoke(gateway, revocation({ userId: 'user-1', workspaceId: 'workspace-1' }));

    expect(client.leave).toHaveBeenCalledWith('workspace:workspace-1');
    expect(client.emit).toHaveBeenCalledWith('exocortex.subscription.revoked', {
      workspaceId: 'workspace-1',
      reason: 'workspace_membership_removed',
    });
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('leaves the other workspaces on the same socket alone', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const client = createSocket();
    await gateway.handleConnection(client);
    await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });
    await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-2' });

    revoke(gateway, revocation({ workspaceId: 'workspace-2' }));

    expect(client.leave).toHaveBeenCalledTimes(1);
    expect(client.leave).toHaveBeenCalledWith('workspace:workspace-2');
  });

  /**
   * Issue #232: a grantee is not a member, so it holds no subscription the
   * drop could tell it about, and its navigation would go on listing a page
   * whose grant is gone.
   */
  it('tells every socket of a grantee that its grants changed, subscribed or not', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const first = createSocket('socket-1');
    const second = createSocket('socket-2');
    await gateway.handleConnection(first);
    await gateway.handleConnection(second);

    revoke(gateway, revocation({ reason: 'document_share_changed' }));

    for (const socket of [first, second]) {
      expect(socket.emit).toHaveBeenCalledWith('exocortex.grants.changed', {
        workspaceId: 'workspace-1',
      });
      expect(socket.leave).not.toHaveBeenCalled();
      expect(socket.disconnect).not.toHaveBeenCalled();
    }
  });

  it('says nothing about grants for a change of membership', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const client = createSocket();
    await gateway.handleConnection(client);

    revoke(gateway, revocation({ reason: 'workspace_role_changed' }));

    expect(client.emit).not.toHaveBeenCalledWith('exocortex.grants.changed', expect.anything());
  });

  it('disconnects every socket of an account that was switched off', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const first = createSocket('socket-1');
    const second = createSocket('socket-2');
    await gateway.handleConnection(first);
    await gateway.handleConnection(second);

    revoke(gateway, revocation({ workspaceId: null, reason: 'account_disabled' }));

    expect(first.disconnect).toHaveBeenCalledWith(true);
    expect(second.disconnect).toHaveBeenCalledWith(true);
  });

  it('touches nobody else', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const client = createSocket();
    await gateway.handleConnection(client);
    await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });

    revoke(gateway, revocation({ userId: 'somebody-else' }));

    expect(client.leave).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  /**
   * The net under the channel: a revocation published while this instance was
   * not listening is caught by the sweep instead of lasting until the tab is
   * closed.
   */
  it('drops a subscription the database no longer backs, without any event', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }));
    const client = createSocket();
    await gateway.handleConnection(client);
    await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });

    // The membership is gone by the time the sweep runs.
    const sweepable = gateway as unknown as {
      access: { findMembershipRole: () => Promise<string | null> };
      recheckSubscriptions: () => Promise<void>;
    };
    sweepable.access.findMembershipRole = async () => null;
    await sweepable.recheckSubscriptions();

    expect(client.leave).toHaveBeenCalledWith('workspace:workspace-1');
  });

  it('disconnects a disabled account during the sweep', async () => {
    const gateway = createGateway(async () => ({ userId: 'user-1' }), {
      findDisabledUserIds: async () => new Set(['user-1']),
    });
    const client = createSocket();
    await gateway.handleConnection(client);

    await (
      gateway as unknown as { recheckSubscriptions: () => Promise<void> }
    ).recheckSubscriptions();

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  /**
   * ADR-087: a model's reasoning goes to the person who asked, never to the
   * workspace room, and not to a tab of theirs that left the workspace.
   */
  describe('reasoning', () => {
    function reasoningEvent(recipientUserId: string): ApplicationEvent {
      return {
        type: 'ai.run.reasoning',
        workspaceId: 'workspace-1',
        emittedAt: new Date().toISOString(),
        correlationId: 'test',
        payload: { runId: 'run-1', recipientUserId, turn: 1, delta: 'Hm.', sequence: 1 },
      };
    }

    function deliver(gateway: RealtimeGateway, event: ApplicationEvent): void {
      (
        gateway as unknown as { broadcastLocally: (input: ApplicationEvent) => void }
      ).broadcastLocally(event);
    }

    function eventsEmitted(client: Socket): unknown[] {
      return vi
        .mocked(client.emit)
        .mock.calls.filter(([name]) => name === 'exocortex.event')
        .map(([, event]) => event);
    }

    it('reaches only the recipient, and only where they are subscribed', async () => {
      const sessions: Record<string, string> = {
        asker: 'user-1',
        other: 'user-2',
        elsewhere: 'user-1',
      };
      const gateway = createGateway(async () => null);
      const clients = Object.fromEntries(
        Object.keys(sessions).map((name) => [name, createSocket(name)]),
      );
      for (const [name, client] of Object.entries(clients)) {
        (
          gateway as unknown as { authService: { verifySession: () => Promise<unknown> } }
        ).authService.verifySession = async () => ({ userId: sessions[name] });
        await gateway.handleConnection(client);
      }
      await gateway.subscribeWorkspace(clients.asker!, { workspaceId: 'workspace-1' });
      await gateway.subscribeWorkspace(clients.other!, { workspaceId: 'workspace-1' });
      await gateway.subscribeWorkspace(clients.elsewhere!, { workspaceId: 'workspace-2' });
      // The room path must not be taken at all.
      const to = vi.fn(() => ({ emit: vi.fn() }));
      (gateway as unknown as { server: { to: typeof to } }).server = { to };

      const event = reasoningEvent('user-1');
      deliver(gateway, event);

      expect(eventsEmitted(clients.asker!)).toEqual([event]);
      expect(eventsEmitted(clients.other!)).toEqual([]);
      expect(eventsEmitted(clients.elsewhere!)).toEqual([]);
      expect(to).not.toHaveBeenCalled();
    });
  });

  /**
   * Issue #315: a reader who holds only a page grant follows single pages.
   * Every case that must deliver nothing is here, because that is the half a
   * browser cannot show: a missing event looks exactly like a quiet page.
   */
  describe('page subscriptions', () => {
    /**
     * A workspace of five pages and the access rules of ADR-044 over it:
     * `page-above` holds the shared page `page-shared`, which holds the row `page-row` and a
     * database `page-inner`; `page-beside` is its sibling. The grantee's grant can be
     * changed or withdrawn while the sockets stay open, like the row in the
     * database it stands for.
     */
    const parents: Record<string, string | null> = {
      'page-above': null,
      'page-shared': 'page-above',
      'page-row': 'page-shared',
      'page-inner': 'page-shared',
      'page-beside': 'page-above',
    };
    let grant: { rootId: string; scope: 'SUBTREE' | 'PAGE_ONLY' } | null;
    const findDocumentContext = vi.fn(async (pageId: string, userId: string) => {
      if (!(pageId in parents)) return null;
      const found = { workspaceId: 'workspace-1' };
      if (userId === 'member') return found;
      if (userId !== 'grantee' || grant === null) return null;
      if (pageId === grant.rootId) return found;
      if (grant.scope === 'PAGE_ONLY') return null;
      for (let at = parents[pageId] ?? null; at !== null; at = parents[at] ?? null) {
        if (at === grant.rootId) return found;
      }
      return null;
    });

    function rowChanged(databaseId: string, rowId: string, workspaceId = 'workspace-1') {
      return {
        type: 'database.row.updated',
        workspaceId,
        emittedAt: new Date().toISOString(),
        correlationId: 'test',
        payload: { documentId: databaseId, rowId },
      } as ApplicationEvent;
    }

    function columnChanged(databaseId: string): ApplicationEvent {
      return {
        type: 'database.property.changed',
        workspaceId: 'workspace-1',
        emittedAt: new Date().toISOString(),
        correlationId: 'test',
        payload: { documentId: databaseId },
      };
    }

    async function connect(
      userId: string,
    ): Promise<{ gateway: RealtimeGateway; client: Socket; roomEmit: ReturnType<typeof vi.fn> }> {
      const gateway = createGateway(async () => ({ userId }), {
        findDocumentContext:
          findDocumentContext as unknown as WorkspaceAccessService['findDocumentContext'],
        findMembershipRole: async () => (userId === 'member' ? 'MEMBER' : null),
      });
      const client = createSocket(userId);
      await gateway.handleConnection(client);
      const roomEmit = vi.fn();
      (gateway as unknown as { server: { to: () => { emit: typeof roomEmit } } }).server = {
        to: () => ({ emit: roomEmit }),
      };
      return { gateway, client, roomEmit };
    }

    async function deliver(gateway: RealtimeGateway, event: ApplicationEvent): Promise<void> {
      (
        gateway as unknown as { broadcastLocally: (input: ApplicationEvent) => void }
      ).broadcastLocally(event);
      // Delivery asks the database first; let those answers land.
      for (let round = 0; round < 5; round += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    function received(client: Socket): unknown[] {
      return vi
        .mocked(client.emit)
        .mock.calls.filter(([name]) => name === 'exocortex.event')
        .map(([, event]) => event);
    }

    beforeEach(() => {
      grant = { rootId: 'page-shared', scope: 'SUBTREE' };
      findDocumentContext.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('brings a value changed in a shared database to its reader, without the room', async () => {
      const { gateway, client } = await connect('grantee');
      expect(await gateway.subscribePage(client, { documentId: 'page-shared' })).toEqual({
        ok: true,
        room: 'page:page-shared',
      });
      // The workspace room stays closed to a grantee, as before.
      expect(
        await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' }),
      ).toMatchObject({ ok: false });

      const event = rowChanged('page-shared', 'page-row');
      await deliver(gateway, event);

      expect(received(client)).toEqual([event]);
    });

    it('reaches a reader following the row page itself', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-row' });

      const event = rowChanged('page-shared', 'page-row');
      await deliver(gateway, event);

      expect(received(client)).toEqual([event]);
    });

    it('refuses a page beside the grant and delivers nothing about it', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      expect(await gateway.subscribePage(client, { documentId: 'page-beside' })).toMatchObject({
        ok: false,
        code: 'document_access_denied',
      });
      await deliver(gateway, rowChanged('page-beside', 'beside-row'));
      await deliver(gateway, columnChanged('page-beside'));

      expect(received(client)).toEqual([]);
    });

    it('refuses the page above the grant and delivers nothing about it', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      expect(await gateway.subscribePage(client, { documentId: 'page-above' })).toMatchObject({
        ok: false,
        code: 'document_access_denied',
      });
      await deliver(gateway, columnChanged('page-above'));

      expect(received(client)).toEqual([]);
    });

    it('answers a missing page exactly like a forbidden one', async () => {
      const { gateway, client } = await connect('grantee');

      const missing = await gateway.subscribePage(client, { documentId: 'page-nowhere' });
      const forbidden = await gateway.subscribePage(client, { documentId: 'page-beside' });

      expect(missing).toEqual(forbidden);
    });

    it('gives a grant on one page nothing below it', async () => {
      grant = { rootId: 'page-shared', scope: 'PAGE_ONLY' };
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      expect(await gateway.subscribePage(client, { documentId: 'page-row' })).toMatchObject({
        ok: false,
      });
      expect(await gateway.subscribePage(client, { documentId: 'page-inner' })).toMatchObject({
        ok: false,
      });
      await deliver(gateway, columnChanged('page-inner'));
      await deliver(gateway, rowChanged('page-inner', 'inner-row'));

      expect(received(client)).toEqual([]);
    });

    it('stops on a socket that is already open once the grant is withdrawn', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });
      await deliver(gateway, rowChanged('page-shared', 'page-row'));
      expect(received(client)).toHaveLength(1);

      grant = null;
      revoke(gateway, revocation({ userId: 'grantee', reason: 'document_share_changed' }));
      await deliver(gateway, rowChanged('page-shared', 'page-row'));

      expect(received(client)).toHaveLength(1);
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('asks the database again when the revocation message never arrives', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });
      await deliver(gateway, rowChanged('page-shared', 'page-row'));
      expect(received(client)).toHaveLength(1);

      grant = null;
      vi.setSystemTime(Date.now() + 2_001);
      await deliver(gateway, rowChanged('page-shared', 'page-row'));

      expect(received(client)).toHaveLength(1);
    });

    it('asks the database once for a burst rather than once per event', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });
      findDocumentContext.mockClear();

      for (let cell = 0; cell < 5; cell += 1)
        await deliver(gateway, rowChanged('page-shared', 'page-row'));

      expect(received(client)).toHaveLength(5);
      expect(findDocumentContext).toHaveBeenCalledTimes(1);
    });

    it('carries only the database events, nothing else about the page', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      await deliver(gateway, {
        type: 'document.materialized',
        workspaceId: 'workspace-1',
        emittedAt: new Date().toISOString(),
        correlationId: 'test',
        payload: {
          documentId: 'page-shared',
          schemaVersion: 1,
          materializedAt: new Date().toISOString(),
          plainTextLength: 1,
        },
      });

      expect(received(client)).toEqual([]);
    });

    it('delivers nothing when the event names another workspace than the page', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      await deliver(gateway, rowChanged('page-shared', 'page-row', 'workspace-2'));

      expect(received(client)).toEqual([]);
    });

    it('stops after the page is let go of, and after the socket closed', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });
      gateway.unsubscribePage(client, { documentId: 'page-shared' });
      await deliver(gateway, rowChanged('page-shared', 'page-row'));
      expect(received(client)).toEqual([]);

      await gateway.subscribePage(client, { documentId: 'page-shared' });
      gateway.handleDisconnect(client);
      await deliver(gateway, rowChanged('page-shared', 'page-row'));
      expect(received(client)).toEqual([]);
    });

    it('leaves members to their room and never sends them an event twice', async () => {
      const { gateway, client, roomEmit } = await connect('member');
      await gateway.subscribeWorkspace(client, { workspaceId: 'workspace-1' });
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      const event = rowChanged('page-shared', 'page-row');
      await deliver(gateway, event);

      expect(roomEmit).toHaveBeenCalledWith('exocortex.event', event);
      expect(received(client)).toEqual([]);
    });

    it('lets go of a followed page the sweep finds unreadable', async () => {
      const { gateway, client } = await connect('grantee');
      await gateway.subscribePage(client, { documentId: 'page-shared' });

      grant = null;
      await (
        gateway as unknown as { recheckSubscriptions: () => Promise<void> }
      ).recheckSubscriptions();

      expect((client.data as { watchedPages: Set<string> }).watchedPages.size).toBe(0);
    });
  });
});
