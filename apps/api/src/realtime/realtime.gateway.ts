import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { type Server, type Socket } from 'socket.io';

import { canSubscribeToWorkspaceRoom, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type ApplicationEvent,
  type AuthorizationRevocation,
  isRealtimeDeliverable,
  pageSubscriptionSubjects,
  REALTIME_EVENT_NAME,
  REALTIME_GRANTS_CHANGED_EVENT_NAME,
  REALTIME_REVOCATION_EVENT_NAME,
  REALTIME_SOCKET_PATH,
  subscribePageMessageSchema,
  subscribeWorkspaceMessageSchema,
  type SubscriptionResult,
  userRoom,
  workspaceRoom,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { RedisEventBus, RedisRevocationBus } from '@exocortex/queue';

import { AuthService } from '../auth/auth.service';
import { API_ENV, LOGGER } from '../common/logger.provider';

import { splitRunEvent } from './run-event-privacy';

interface SocketData {
  userId?: string;
  /**
   * The credential this socket was opened with, when it is one that can be
   * revoked on its own (issue #434): `app:<deviceId>` for a signed-in app.
   * Unset for a browser's cookie session, the only kind the handshake takes
   * today, so a revocation naming a credential reaches none of those.
   */
  credentialId?: string;
  /**
   * Resolves once `handleConnection` has finished deciding who this socket is.
   *
   * Socket.IO does not wait for an asynchronous connection handler before it
   * delivers the first message, so a `workspace.subscribe` that arrives while
   * the session is still being verified used to find `userId` unset and be
   * answered `unauthenticated`. The socket stayed open and connected, the
   * client had no reason to try again, and that browser was deaf to every
   * workspace event until the tab was reloaded: a page created from MCP never
   * appeared in the tree, a rename never arrived. The window is small and opens
   * whenever session verification is slow, which is exactly when the server is
   * busy.
   */
  authenticated?: Promise<void>;
  subscribedWorkspaces: Set<string>;
  /**
   * Pages this socket asked to hear about one by one (issue #315), because
   * its account reaches them through a grant rather than a membership. Being
   * in this set authorizes nothing: every delivery asks the database again.
   */
  watchedPages: Set<string>;
}

function socketData(client: Socket): SocketData {
  const existing = client.data as Partial<SocketData>;
  if (existing.subscribedWorkspaces === undefined) {
    existing.subscribedWorkspaces = new Set<string>();
  }
  if (existing.watchedPages === undefined) {
    existing.watchedPages = new Set<string>();
  }
  return existing as SocketData;
}

/**
 * How long one answer to "may this account still read this page" is reused
 * for page subscriptions (issue #315).
 *
 * A burst of cell edits sends one event per cell, and asking the database for
 * each would cost three queries a cell per reader. Two seconds is the whole
 * window in which an answer can be stale: a withdrawn grant also clears every
 * answer about its account the moment the revocation arrives, so the window
 * only matters when that message is lost or a page was moved out of a shared
 * branch, which publishes none.
 */
const PAGE_DECISION_TTL_MS = 2_000;

/**
 * How many pages one socket may follow at once. A shared view shows a page,
 * the databases on it and a row beside them; a socket asking for more than
 * this is not a browser showing pages.
 */
const MAX_WATCHED_PAGES_PER_SOCKET = 32;

/** The label a page subscription is acknowledged with; no Socket.IO room. */
function pageSubscriptionLabel(documentId: string): string {
  return `page:${documentId}`;
}

/**
 * How often every open socket's subscriptions are checked against the database.
 *
 * The revocation channel is the fast path and normally the only one that does
 * anything; this sweep is the net under it, for the second when a process was
 * starting up and missed a message, or when Redis dropped one. A minute is
 * short enough that a stale subscription is a curiosity rather than a hole, and
 * long enough that the queries do not matter: one per subscribed workspace.
 */
const SUBSCRIPTION_RECHECK_INTERVAL_MS = 60_000;

/**
 * Application realtime channel.
 *
 * Deliberately separate from the Yjs/Hocuspocus protocol (ADR-008): domain events
 * never travel over the collaboration socket and vice versa.
 *
 * Security model:
 *  * the handshake is authenticated with the session cookie; unauthenticated
 *    sockets are disconnected immediately
 *  * clients never send raw room names, only a `workspaceId`
 *  * every subscription re-checks workspace membership on the server
 *  * a reader holding only a page grant follows single pages instead
 *    (`page.subscribe`, issue #315): a short allowlist of event types, each
 *    delivery re-authorized against the database
 *  * the handshake is only accepted from the browser origins the REST API
 *    allows; `RealtimeIoAdapter` sets that list (issue #421), because it comes
 *    from the environment and this decorator is read before there is one
 */
@Injectable()
@WebSocketGateway({
  path: REALTIME_SOCKET_PATH,
  serveClient: false,
  transports: ['websocket', 'polling'],
})
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy
{
  @WebSocketServer()
  private server!: Server;

  private readonly bus: RedisEventBus;

  private readonly revocations: RedisRevocationBus;

  /**
   * Local sockets per user, so a revocation does not have to walk every socket
   * on the instance. Maintained by `handleConnection` and `handleDisconnect`;
   * sockets that never authenticated never appear here.
   */
  private readonly socketsByUser = new Map<string, Set<Socket>>();

  /** Local sockets per page they follow (issue #315). */
  private readonly watchersByPage = new Map<string, Set<Socket>>();

  /**
   * Recent answers to "which workspace does this page belong to, if this
   * account may read it", keyed by account and page. `null` is a refusal.
   * See `PAGE_DECISION_TTL_MS`.
   */
  private readonly pageDecisions = new Map<
    string,
    { expiresAt: number; workspaceId: Promise<string | null> }
  >();

  private recheckTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly authService: AuthService,
    private readonly access: WorkspaceAccessService,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(API_ENV) env: ApiEnv,
  ) {
    this.bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
    this.revocations = new RedisRevocationBus({ redisUrl: env.REDIS_URL, logger });
  }

  async onModuleInit(): Promise<void> {
    // Events published by the worker or by another API instance are forwarded to
    // the sockets connected to *this* instance.
    await this.bus.subscribe((event) => {
      this.broadcastLocally(event);
    });
    // Authorization that was withdrawn elsewhere -- in this process, in another
    // API instance, in the admin area -- reaches the sockets held here.
    await this.revocations.subscribe((revocation) => {
      this.applyRevocation(revocation);
    });
    this.recheckTimer = setInterval(() => {
      void this.recheckSubscriptions();
    }, SUBSCRIPTION_RECHECK_INTERVAL_MS);
    this.recheckTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.recheckTimer !== null) {
      clearInterval(this.recheckTimer);
      this.recheckTimer = null;
    }
    await this.bus.close();
    await this.revocations.close();
  }

  /** Publishes a revocation to every API and collaboration instance. */
  async publishRevocation(revocation: AuthorizationRevocation): Promise<void> {
    await this.revocations.publish(revocation);
  }

  /** Publishes an event to every API instance. */
  async publish(event: ApplicationEvent): Promise<void> {
    await this.bus.publish(event);
  }

  private broadcastLocally(event: ApplicationEvent): void {
    // An outbox-only event names a person to the mail that tells them; it has
    // no business in a room, whoever put it on the bus (issue #220).
    if (!isRealtimeDeliverable(event.type)) {
      this.logger.warn('Dropped an outbox-only event that reached the realtime bus', {
        type: event.type,
        workspaceId: event.workspaceId,
      });
      return;
    }
    if (event.type === 'ai.run.reasoning') {
      this.deliverToRecipient(event, event.payload.recipientUserId);
      return;
    }
    // A requester-only run's text goes to its requester; the room hears that
    // it is alive and when it ends, without the words (issue #357).
    const split = splitRunEvent(event);
    if (split !== null) {
      this.deliverToRecipient(event, split.recipientUserId);
      const own = [...(this.socketsByUser.get(split.recipientUserId) ?? [])].map(
        (socket) => socket.id,
      );
      this.server
        ?.to(workspaceRoom(event.workspaceId))
        .except(own)
        .emit(REALTIME_EVENT_NAME, split.forRoom);
      return;
    }
    this.server?.to(workspaceRoom(event.workspaceId)).emit(REALTIME_EVENT_NAME, event);
    this.deliverToPageWatchers(event);
  }

  /**
   * Delivers an event to the sockets following one of the pages it is about
   * (issue #315), each only after the database confirmed that its account may
   * still read that page, in the event's workspace.
   *
   * Never through a Socket.IO room: a room is a list decided when somebody
   * joined it, and a grant can be withdrawn, narrowed or moved away from under
   * a page while the socket stays open. A socket that already has the event
   * through its workspace room is skipped, so a member never hears it twice.
   * A failed lookup delivers nothing; a missed event costs a reader a reload,
   * a wrong one costs the owner a page.
   */
  private deliverToPageWatchers(event: ApplicationEvent): void {
    const subjects = pageSubscriptionSubjects(event);
    if (subjects.length === 0 || this.watchersByPage.size === 0) return;

    const candidates = new Map<Socket, string[]>();
    for (const pageId of new Set(subjects)) {
      for (const socket of this.watchersByPage.get(pageId) ?? []) {
        if (socketData(socket).subscribedWorkspaces.has(event.workspaceId)) continue;
        const pages = candidates.get(socket);
        if (pages === undefined) candidates.set(socket, [pageId]);
        else pages.push(pageId);
      }
    }
    for (const [socket, pages] of candidates) {
      void this.deliverIfAuthorized(socket, pages, event);
    }
  }

  private async deliverIfAuthorized(
    socket: Socket,
    pages: readonly string[],
    event: ApplicationEvent,
  ): Promise<void> {
    const data = socketData(socket);
    const userId = data.userId;
    if (userId === undefined) return;
    try {
      for (const pageId of pages) {
        const workspaceId = await this.pageWorkspaceFor(userId, pageId);
        if (workspaceId !== event.workspaceId) continue;
        // The socket may have let go of the page, or closed, while the
        // database was being asked.
        if (!data.watchedPages.has(pageId) || data.userId !== userId) return;
        socket.emit(REALTIME_EVENT_NAME, event);
        return;
      }
    } catch (error) {
      this.logger.error('Page subscription delivery check failed', error, {
        socketId: socket.id,
        userId,
        type: event.type,
      });
    }
  }

  /**
   * The workspace of a page this account may read, or `null`. Answers from
   * `pageDecisions` while fresh; the lookup itself is the one every route
   * takes (`findDocumentContext`), so a grant, its scope and the hierarchy
   * are decided exactly as they are for an HTTP read of the page.
   */
  private pageWorkspaceFor(userId: string, pageId: string): Promise<string | null> {
    const key = `${userId}\u0000${pageId}`;
    const now = Date.now();
    const cached = this.pageDecisions.get(key);
    if (cached !== undefined && cached.expiresAt > now) return cached.workspaceId;

    const workspaceId = this.access
      .findDocumentContext(pageId, userId)
      .then((context) => context?.workspaceId ?? null);
    this.pageDecisions.set(key, { expiresAt: now + PAGE_DECISION_TTL_MS, workspaceId });
    // A failed lookup is not remembered; the next event asks again.
    workspaceId.catch(() => {
      if (this.pageDecisions.get(key)?.workspaceId === workspaceId) this.pageDecisions.delete(key);
    });
    return workspaceId;
  }

  /** Drops every remembered page answer about one account. */
  private forgetPageDecisions(userId: string): void {
    const prefix = `${userId}\u0000`;
    for (const key of [...this.pageDecisions.keys()]) {
      if (key.startsWith(prefix)) this.pageDecisions.delete(key);
    }
  }

  private prunePageDecisions(): void {
    const now = Date.now();
    for (const [key, entry] of [...this.pageDecisions]) {
      if (entry.expiresAt <= now) this.pageDecisions.delete(key);
    }
  }

  private watchPage(client: Socket, documentId: string): void {
    socketData(client).watchedPages.add(documentId);
    const existing = this.watchersByPage.get(documentId);
    if (existing === undefined) this.watchersByPage.set(documentId, new Set([client]));
    else existing.add(client);
  }

  private unwatchPage(client: Socket, documentId: string): void {
    socketData(client).watchedPages.delete(documentId);
    const existing = this.watchersByPage.get(documentId);
    if (existing === undefined) return;
    existing.delete(client);
    if (existing.size === 0) this.watchersByPage.delete(documentId);
  }

  /**
   * Delivers an event to one person's sockets, and only those still subscribed
   * to its workspace (ADR-087). Both conditions, not either: the user room
   * alone would reach a tab whose membership was just withdrawn, and the
   * workspace room alone is everybody.
   */
  private deliverToRecipient(event: ApplicationEvent, userId: string): void {
    for (const socket of this.socketsByUser.get(userId) ?? []) {
      if (!socketData(socket).subscribedWorkspaces.has(event.workspaceId)) continue;
      socket.emit(REALTIME_EVENT_NAME, event);
    }
  }

  async handleConnection(client: Socket): Promise<void> {
    // Published *before* the first await, so a message that arrives during
    // verification has something to wait for. See `SocketData.authenticated`.
    const data = socketData(client);
    const verification = this.authService.verifySession(
      client.handshake.headers as Record<string, string | string[] | undefined>,
    );
    // Never a rejected promise: a waiting subscription must fall through to the
    // `userId === undefined` check below, not blow up in the message handler.
    data.authenticated = verification.then(
      () => undefined,
      () => undefined,
    );

    const session = await verification;

    if (session === null) {
      this.logger.warn('Rejected unauthenticated realtime connection', { socketId: client.id });
      client.emit(REALTIME_EVENT_NAME, {
        type: 'connection.rejected',
        reason: 'unauthenticated',
      });
      client.disconnect(true);
      return;
    }

    data.userId = session.userId;
    this.track(session.userId, client);
    await client.join(userRoom(session.userId));
    // `info`, not `debug`: this line and its counterpart in `handleDisconnect`
    // are the only server-side record of a socket's lifetime, and a deployment
    // runs at `info`. Without them an outage looks identical to a browser that
    // never called -- the nginx access log shows a 101 either way, because it
    // logs a websocket only once it has already closed. (2026-09-08)
    this.logger.info('Realtime connection established', {
      socketId: client.id,
      userId: session.userId,
    });
  }

  handleDisconnect(client: Socket): void {
    const { userId, watchedPages } = socketData(client);
    if (userId !== undefined) this.forget(userId, client);
    for (const documentId of [...watchedPages]) this.unwatchPage(client, documentId);
    this.logger.info('Realtime connection closed', {
      socketId: client.id,
      userId,
    });
  }

  private track(userId: string, client: Socket): void {
    const existing = this.socketsByUser.get(userId);
    if (existing === undefined) {
      this.socketsByUser.set(userId, new Set([client]));
      return;
    }
    existing.add(client);
  }

  private forget(userId: string, client: Socket): void {
    const existing = this.socketsByUser.get(userId);
    if (existing === undefined) return;
    existing.delete(client);
    if (existing.size === 0) this.socketsByUser.delete(userId);
  }

  /**
   * Withdraws what a user's open sockets were allowed to receive (issue #62).
   *
   * A workspace-scoped revocation takes the socket out of that room and says so,
   * which is the whole fix for "a removed member keeps receiving events": the
   * socket survives, because the other workspaces on it are none of this
   * change's business. The browser answers by subscribing again, and that
   * subscription is authorized from scratch -- so a promotion lands through the
   * front door rather than leaking into a connection that predates it.
   *
   * An account-scoped one disconnects instead. There is nothing left for that
   * socket to be right about, and its session row is already gone.
   */
  private applyRevocation(revocation: AuthorizationRevocation): void {
    // Whatever changed, an answer about this account's pages given before it
    // is no answer any more (issue #315).
    this.forgetPageDecisions(revocation.userId);
    const sockets = this.socketsByUser.get(revocation.userId);
    if (sockets === undefined) return;

    for (const socket of [...sockets]) {
      // One credential lost its access (issue #434): only the sockets opened
      // with it are its business, never the person's browser tabs.
      if (
        revocation.credentialId !== undefined &&
        socketData(socket).credentialId !== revocation.credentialId
      ) {
        continue;
      }
      if (revocation.workspaceId === null) {
        this.logger.info('Disconnecting a realtime socket after an account change', {
          socketId: socket.id,
          userId: revocation.userId,
          reason: revocation.reason,
        });
        socket.emit(REALTIME_EVENT_NAME, {
          type: 'connection.rejected',
          reason: revocation.reason,
        });
        socket.disconnect(true);
        continue;
      }

      this.dropSubscription(socket, revocation.workspaceId, revocation.reason);
      // A grantee holds no subscription to the page's workspace, so the drop
      // above says nothing to them. Their navigation lists the page all the
      // same (issue #232), and this is how it learns to read the list again.
      if (revocation.reason === 'document_share_changed') {
        socket.emit(REALTIME_GRANTS_CHANGED_EVENT_NAME, { workspaceId: revocation.workspaceId });
      }
    }
  }

  private dropSubscription(socket: Socket, workspaceId: string, reason: string): void {
    const data = socketData(socket);
    if (!data.subscribedWorkspaces.has(workspaceId)) return;

    data.subscribedWorkspaces.delete(workspaceId);
    void socket.leave(workspaceRoom(workspaceId));
    socket.emit(REALTIME_REVOCATION_EVENT_NAME, { workspaceId, reason });
    this.logger.info('Dropped a realtime subscription after an authorization change', {
      socketId: socket.id,
      userId: data.userId,
      workspaceId,
      reason,
    });
  }

  /**
   * Second line of defence: re-checks every open subscription against the
   * database, and disconnects sockets whose account was switched off.
   *
   * Runs on a timer rather than on an event, so a revocation that was published
   * while this process was not listening still takes effect, just later.
   */
  private async recheckSubscriptions(): Promise<void> {
    this.prunePageDecisions();
    if (this.socketsByUser.size === 0) return;

    try {
      const disabled = await this.access.findDisabledUserIds([...this.socketsByUser.keys()]);

      for (const [userId, sockets] of [...this.socketsByUser]) {
        if (disabled.has(userId)) {
          this.applyRevocation({
            userId,
            workspaceId: null,
            reason: 'account_disabled',
            emittedAt: new Date().toISOString(),
            correlationId: 'realtime-recheck',
          });
          continue;
        }

        for (const socket of [...sockets]) {
          await this.recheckSocket(socket, userId);
        }
      }
    } catch (error) {
      // A failed sweep is a missed net, not a reason to take the gateway down.
      this.logger.error('Realtime subscription re-check failed', error);
    }
  }

  /** One socket's subscriptions, checked against the membership behind them. */
  private async recheckSocket(socket: Socket, userId: string): Promise<void> {
    for (const workspaceId of [...socketData(socket).subscribedWorkspaces]) {
      // The socket's own credential, not the request's: a WebSocket is
      // authenticated by a cookie session, which is never page-confined.
      const role = await this.access.findMembershipRole(workspaceId, userId);
      if (canSubscribeToWorkspaceRoom(role).allowed) continue;
      this.dropSubscription(socket, workspaceId, 'workspace_membership_removed');
    }
    // Followed pages are asked about again on every delivery anyway; letting
    // go of the ones no longer readable keeps the lists from growing. Silent,
    // because a grant that changes announces itself (`grants.changed`) and
    // the browser asks again then.
    for (const documentId of [...socketData(socket).watchedPages]) {
      const context = await this.access.findDocumentContext(documentId, userId);
      if (context === null) this.unwatchPage(socket, documentId);
    }
  }

  @SubscribeMessage('workspace.subscribe')
  async subscribeWorkspace(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<SubscriptionResult> {
    const parsed = subscribeWorkspaceMessageSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, code: 'validation_failed', message: 'Invalid subscription payload' };
    }

    const data = socketData(client);
    // A subscription that overtook the handshake waits for it rather than being
    // turned away; only a socket that really carries no session is refused.
    await data.authenticated;
    if (data.userId === undefined) {
      return { ok: false, code: 'unauthenticated', message: 'Socket is not authenticated' };
    }

    const role = await this.access.findMembershipRole(parsed.data.workspaceId, data.userId);
    const decision = canSubscribeToWorkspaceRoom(role);
    if (!decision.allowed) {
      this.logger.warn('Rejected realtime room subscription', {
        socketId: client.id,
        userId: data.userId,
        workspaceId: parsed.data.workspaceId,
        code: decision.code,
      });
      return { ok: false, code: decision.code, message: decision.reason };
    }

    const room = workspaceRoom(parsed.data.workspaceId);
    await client.join(room);
    data.subscribedWorkspaces.add(parsed.data.workspaceId);
    return { ok: true, room };
  }

  /**
   * Follows one page's events without joining its workspace (issue #315).
   *
   * For a reader who reached the page through a grant: the workspace room is
   * refused to them, and with it every live change of a database value. The
   * page has to be one the account may read now (`findDocumentContext`, the
   * same question an HTTP read asks), and a missing page and a forbidden one
   * answer alike. A member may ask too and gains nothing, because delivery
   * skips a socket that has the event through its room.
   */
  @SubscribeMessage('page.subscribe')
  async subscribePage(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<SubscriptionResult> {
    const parsed = subscribePageMessageSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, code: 'validation_failed', message: 'Invalid subscription payload' };
    }
    const { documentId } = parsed.data;

    const data = socketData(client);
    await data.authenticated;
    const userId = data.userId;
    if (userId === undefined) {
      return { ok: false, code: 'unauthenticated', message: 'Socket is not authenticated' };
    }
    if (
      !data.watchedPages.has(documentId) &&
      data.watchedPages.size >= MAX_WATCHED_PAGES_PER_SOCKET
    ) {
      return {
        ok: false,
        code: 'too_many_subscriptions',
        message: 'This socket follows too many pages already',
      };
    }

    const context = await this.access.findDocumentContext(documentId, userId).catch(() => null);
    if (context === null) {
      this.logger.warn('Rejected realtime page subscription', {
        socketId: client.id,
        userId,
        documentId,
      });
      return {
        ok: false,
        code: 'document_access_denied',
        message: 'Document does not exist or is not visible to this user',
      };
    }
    // The socket may have closed while the database was being asked.
    if (client.disconnected === true) {
      return { ok: false, code: 'unauthenticated', message: 'Socket is not connected' };
    }

    this.watchPage(client, documentId);
    return { ok: true, room: pageSubscriptionLabel(documentId) };
  }

  @SubscribeMessage('page.unsubscribe')
  unsubscribePage(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): SubscriptionResult {
    const parsed = subscribePageMessageSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, code: 'validation_failed', message: 'Invalid subscription payload' };
    }
    this.unwatchPage(client, parsed.data.documentId);
    return { ok: true, room: pageSubscriptionLabel(parsed.data.documentId) };
  }

  @SubscribeMessage('workspace.unsubscribe')
  async unsubscribeWorkspace(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<SubscriptionResult> {
    const parsed = subscribeWorkspaceMessageSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, code: 'validation_failed', message: 'Invalid subscription payload' };
    }
    const room = workspaceRoom(parsed.data.workspaceId);
    await client.leave(room);
    socketData(client).subscribedWorkspaces.delete(parsed.data.workspaceId);
    return { ok: true, room };
  }
}
