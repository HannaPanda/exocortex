import { type ServerResponse } from 'node:http';

import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { type FastifyReply } from 'fastify';

import { AuthorizationError, type VerifiedSession, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type AiRunStreamCloseReason,
  type ApplicationEvent,
  type AuthorizationRevocation,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { RedisEventBus, RedisRevocationBus } from '@exocortex/queue';

import { API_TOKEN_CREDENTIAL_SELECT, assertApiTokenUsable } from '../../auth/api-token-credential';
import { type ExocortexCredential } from '../../auth/session.guard';
import { AppError } from '../../common/app-error';
import {
  getRequestContext,
  type RequestContext,
  runWithRequestContext,
} from '../../common/correlation';
import { API_ENV, LOGGER } from '../../common/logger.provider';
import { PRISMA } from '../../platform/platform-tokens';
import { requireRunReader, RUN_ACCESS_SELECT } from '../run-access';

import { RunDeltaLog } from './run-delta-log';
import {
  closedFrame,
  eventForReader,
  gapFrame,
  isTerminalStatus,
  sseFrame,
  terminalEventFromRow,
  type TerminalRunRow,
} from './run-stream-frames';

/** Seconds between heartbeat comments: under nginx's 300 s and any phone network's patience. */
const HEARTBEAT_MS = 25_000;

/**
 * How often the runs behind open streams are asked whether they ended. The
 * bus normally says so first; a cancellation is never announced by the
 * worker, and a message can be lost, so this is how such an end still
 * arrives. One query for every open stream together.
 */
const STATUS_SWEEP_MS = 5_000;

/**
 * How often each stream's credential and access are asked again (ADR-029).
 * The revocation channel is the fast path; this is the net under it.
 */
const ACCESS_RECHECK_MS = 30_000;

/** A stream is replaced after this long; the client reconnects with `Last-Event-ID`. */
const MAX_STREAM_MS = 60 * 60_000;

/** Streams one account may hold at once. */
const MAX_STREAMS_PER_USER = 10;

/**
 * Bytes a client may leave unread before its stream is ended. A phone on a
 * bad network that cannot keep up reconnects and is served from the delta
 * log, instead of this process buffering for it without end.
 */
const MAX_UNREAD_BYTES = 1024 * 1024;

/** Milliseconds a client waits before reconnecting after a closed stream. */
const RETRY_MS = 3_000;

const RUN_STREAM_SELECT = {
  ...RUN_ACCESS_SELECT,
  id: true,
  status: true,
  resultText: true,
  usage: true,
  errorCode: true,
  errorDetail: true,
  errorDetailKey: true,
  errorDetailArgs: true,
  finishedAt: true,
} as const;

/** The credential a stream was opened with, as the revocation channel names it. */
export interface StreamCredential {
  kind: Exclude<ExocortexCredential, 'service_token'>;
  /** The row behind it: session, `exo_` token or signed-in app. */
  id: string;
  /** `session:<id>`, `token:<id>` or `app:<id>` (see `AuthorizationRevocation`). */
  credentialId: string;
  /** When the credential itself runs out; the stream does not outlive it. */
  expiresAt: number;
}

interface RunStream {
  readonly runId: string;
  readonly userId: string;
  readonly credential: StreamCredential;
  readonly openedAt: number;
  /** The request's context, so a later check asks as the same credential. */
  readonly context: RequestContext;
  readonly raw: ServerResponse;
  /** The last delta sequence this client has. */
  delivered: number;
  open: boolean;
}

/**
 * The credential behind a request, as a stream keeps it, or a refusal for
 * one a stream cannot be held to. A service token is the worker's or an
 * MCP connection's, and neither of them listens to a run.
 */
export function streamCredentialOf(input: {
  credential: ExocortexCredential | undefined;
  session: VerifiedSession;
  apiTokenId?: string;
  appDeviceId?: string;
}): StreamCredential {
  const expiresAt = input.session.expiresAt.getTime();
  switch (input.credential) {
    case 'session':
      return {
        kind: 'session',
        id: input.session.sessionId,
        credentialId: `session:${input.session.sessionId}`,
        expiresAt,
      };
    case 'api_token':
      if (input.apiTokenId !== undefined) {
        return {
          kind: 'api_token',
          id: input.apiTokenId,
          credentialId: `token:${input.apiTokenId}`,
          expiresAt,
        };
      }
      break;
    case 'app_token':
      if (input.appDeviceId !== undefined) {
        return {
          kind: 'app_token',
          id: input.appDeviceId,
          credentialId: `app:${input.appDeviceId}`,
          expiresAt,
        };
      }
      break;
    default:
      break;
  }
  throw AppError.forbidden('A run event stream is opened with a session, an API token or an app');
}

/**
 * The event stream of one AI run for a client with a token (issue #435,
 * ADR-139): `GET /api/ai/runs/:runId/events`.
 *
 * The same events the browser's socket carries, for one run, read from the
 * same event bus and split by the same privacy rule. A stream is authorized
 * when it opens, by the gate every run route goes through
 * (`requireRunReader`), and again on every revocation that names its
 * account or its credential and every `ACCESS_RECHECK_MS`; it ends with the
 * run, with its credential, or when access is withdrawn.
 */
@Injectable()
export class RunEventStreamsService implements OnModuleInit, OnModuleDestroy {
  private readonly bus: RedisEventBus;

  private readonly revocations: RedisRevocationBus;

  private readonly deltas = new RunDeltaLog();

  private readonly byRun = new Map<string, Set<RunStream>>();

  private readonly timers: NodeJS.Timeout[] = [];

  private sweeping = false;

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(API_ENV) env: ApiEnv,
  ) {
    this.bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
    this.revocations = new RedisRevocationBus({ redisUrl: env.REDIS_URL, logger });
  }

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe((event) => {
      this.onEvent(event);
    });
    await this.revocations.subscribe((revocation) => {
      this.applyRevocation(revocation);
    });
    this.every(HEARTBEAT_MS, () => {
      for (const stream of this.streams()) this.write(stream, ': ping\n\n');
    });
    this.every(STATUS_SWEEP_MS, () => {
      void this.sweepEndedRuns();
    });
    this.every(ACCESS_RECHECK_MS, () => {
      for (const stream of this.streams()) void this.recheck(stream);
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const timer of this.timers) clearInterval(timer);
    for (const stream of this.streams()) this.close(stream, 'reconnect');
    await this.bus.close();
    await this.revocations.close();
  }

  /**
   * Opens a stream, or throws the refusal before anything is written: an
   * unknown run, one this account may not read, and one that belongs to
   * somebody else alone all answer `not_found` (ADR-108).
   */
  async open(input: {
    runId: string;
    userId: string;
    credential: StreamCredential;
    lastEventId: number;
    reply: FastifyReply;
  }): Promise<void> {
    const run = await requireRunReader(
      this.access,
      await this.prisma.aiRun.findUnique({
        where: { id: input.runId },
        select: RUN_STREAM_SELECT,
      }),
      input.userId,
    );
    if (this.countFor(input.userId) >= MAX_STREAMS_PER_USER) {
      throw new AppError('rate_limited', 'This account already holds the most run streams it may');
    }

    const { raw } = input.reply;
    input.reply.hijack();
    // No `connection` header: Node answers what the request asked for. Saying
    // `keep-alive` to a `Connection: close` made nginx reuse a connection Node
    // had finished with, and the next request on it failed with a bare 400.
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-store, no-transform',
      // nginx buffers nothing under /api/ already; this keeps any other
      // proxy from holding the deltas back until the stream ends.
      'x-accel-buffering': 'no',
    });
    raw.write(`retry: ${String(RETRY_MS)}\n\n`);

    const stream: RunStream = {
      runId: run.id,
      userId: input.userId,
      credential: input.credential,
      openedAt: Date.now(),
      context: { ...(getRequestContext() ?? { correlationId: 'run-event-stream' }) },
      raw,
      delivered: input.lastEventId,
      open: true,
    };

    // A run that already ended: its end, and nothing else.
    if (isTerminalStatus(run.status)) {
      this.finish(stream, run);
      return;
    }

    // Registered and replayed in one synchronous step, so no live delta can
    // slip in between the two and arrive twice or not at all.
    this.register(stream);
    raw.on('close', () => {
      stream.open = false;
      this.unregister(stream);
    });
    for (const event of this.deltas.since(run.id, stream.delivered).events) {
      this.deliver(stream, event);
    }
    this.logger.info('Run event stream opened', {
      runId: run.id,
      userId: input.userId,
      credential: input.credential.kind,
      resumedAfter: input.lastEventId,
    });

    // The run may have ended between the read above and the registration,
    // with its event already gone past.
    await this.finishIfEnded(run.id);
  }

  private every(ms: number, task: () => void): void {
    const timer = setInterval(task, ms);
    timer.unref();
    this.timers.push(timer);
  }

  private streams(): RunStream[] {
    return [...this.byRun.values()].flatMap((streams) => [...streams]);
  }

  private countFor(userId: string): number {
    return this.streams().filter((stream) => stream.userId === userId).length;
  }

  private register(stream: RunStream): void {
    const existing = this.byRun.get(stream.runId);
    if (existing === undefined) this.byRun.set(stream.runId, new Set([stream]));
    else existing.add(stream);
  }

  private unregister(stream: RunStream): void {
    const existing = this.byRun.get(stream.runId);
    if (existing === undefined) return;
    existing.delete(stream);
    if (existing.size === 0) this.byRun.delete(stream.runId);
  }

  /** One event from the bus: into the delta log, then to the run's streams. */
  private onEvent(event: ApplicationEvent): void {
    if (event.type === 'ai.run.progress') this.deltas.record(event);
    const runId =
      event.type.startsWith('ai.run.') && 'runId' in event.payload ? event.payload.runId : null;
    if (runId === null) return;
    for (const stream of [...(this.byRun.get(runId) ?? [])]) this.deliver(stream, event);
    if (event.type === 'ai.run.completed' || event.type === 'ai.run.failed') {
      this.deltas.forget(runId);
    }
  }

  private deliver(stream: RunStream, event: ApplicationEvent): void {
    if (!stream.open) return;
    const visible = eventForReader(event, stream.runId, stream.userId);
    if (visible === null) return;
    if (visible.type === 'ai.run.progress') {
      const { sequence } = visible.payload;
      if (sequence <= stream.delivered) return;
      if (sequence > stream.delivered + 1) {
        this.write(stream, gapFrame(stream.runId, stream.delivered, sequence));
      }
      stream.delivered = sequence;
      this.write(stream, sseFrame(visible.type, visible, sequence));
      return;
    }
    this.write(stream, sseFrame(visible.type, visible));
    if (visible.type === 'ai.run.completed' || visible.type === 'ai.run.failed') {
      this.close(stream, null);
    }
  }

  private write(stream: RunStream, frame: string): void {
    if (!stream.open) return;
    stream.raw.write(frame);
    if (stream.raw.writableLength > MAX_UNREAD_BYTES) this.close(stream, 'reconnect');
  }

  /** Ends a stream; with a reason when the run itself has not ended. */
  private close(stream: RunStream, reason: AiRunStreamCloseReason | null): void {
    if (!stream.open) return;
    if (reason !== null) stream.raw.write(closedFrame(stream.runId, reason));
    stream.open = false;
    this.unregister(stream);
    stream.raw.end();
    this.logger.info('Run event stream closed', {
      runId: stream.runId,
      userId: stream.userId,
      credential: stream.credential.kind,
      reason: reason ?? 'run_ended',
    });
  }

  /** Writes the run's end from its row and ends the stream. */
  private finish(stream: RunStream, run: TerminalRunRow): void {
    const event = terminalEventFromRow(run, stream.context.correlationId);
    if (event === null) return;
    this.deliver(stream, event);
  }

  private async finishIfEnded(runId: string): Promise<void> {
    try {
      const run = await this.prisma.aiRun.findUnique({
        where: { id: runId },
        select: RUN_STREAM_SELECT,
      });
      if (run === null || !isTerminalStatus(run.status)) return;
      for (const stream of [...(this.byRun.get(runId) ?? [])]) this.finish(stream, run);
      this.deltas.forget(runId);
    } catch (error) {
      this.logger.error('Run event stream status check failed', error, { runId });
    }
  }

  /** The net for ends nobody announced, and the streams that ran out of time. */
  private async sweepEndedRuns(): Promise<void> {
    this.deltas.prune();
    const now = Date.now();
    for (const stream of this.streams()) {
      if (now >= stream.credential.expiresAt) this.close(stream, 'credential_expired');
      else if (now - stream.openedAt >= MAX_STREAM_MS) this.close(stream, 'reconnect');
    }
    const runIds = [...this.byRun.keys()];
    if (runIds.length === 0 || this.sweeping) return;
    this.sweeping = true;
    try {
      const ended = await this.prisma.aiRun.findMany({
        where: { id: { in: runIds }, status: { notIn: ['PENDING', 'RUNNING'] } },
        select: RUN_STREAM_SELECT,
      });
      for (const run of ended) {
        for (const stream of [...(this.byRun.get(run.id) ?? [])]) this.finish(stream, run);
        this.deltas.forget(run.id);
      }
    } catch (error) {
      this.logger.error('Run event stream sweep failed', error);
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * Authorization was withdrawn somewhere (ADR-029). One credential's
   * revocation ends only the streams opened with it; the account's ends all
   * of them; a workspace's or a page's is asked about again at once.
   */
  applyRevocation(revocation: AuthorizationRevocation): void {
    for (const stream of this.streams()) {
      if (stream.userId !== revocation.userId) continue;
      if (revocation.credentialId !== undefined) {
        if (revocation.credentialId === stream.credential.credentialId) {
          this.close(stream, 'credential_revoked');
        }
        continue;
      }
      if (revocation.workspaceId === null) {
        this.close(stream, 'access_revoked');
        continue;
      }
      void this.recheck(stream);
    }
  }

  /** Asks again whether the stream's credential still holds and still reaches the run. */
  private async recheck(stream: RunStream): Promise<void> {
    if (!stream.open) return;
    if (Date.now() >= stream.credential.expiresAt) {
      this.close(stream, 'credential_expired');
      return;
    }
    try {
      if (!(await this.credentialHolds(stream.credential))) {
        this.close(stream, 'credential_revoked');
        return;
      }
      // As the credential that opened it: a confined token stays confined.
      await runWithRequestContext({ ...stream.context }, async () =>
        requireRunReader(
          this.access,
          await this.prisma.aiRun.findUnique({
            where: { id: stream.runId },
            select: RUN_ACCESS_SELECT,
          }),
          stream.userId,
        ),
      );
    } catch (error) {
      // A refusal, in either of the two shapes the gate throws it.
      if (error instanceof AppError || error instanceof AuthorizationError) {
        this.close(stream, 'access_revoked');
        return;
      }
      // The database did not answer; the next check asks again.
      this.logger.error('Run event stream access check failed', error, { runId: stream.runId });
    }
  }

  private async credentialHolds(credential: StreamCredential): Promise<boolean> {
    switch (credential.kind) {
      case 'session': {
        const session = await this.prisma.session.findUnique({
          where: { id: credential.id },
          select: { expiresAt: true },
        });
        return session !== null && session.expiresAt.getTime() > Date.now();
      }
      case 'api_token': {
        const token = await this.prisma.apiToken.findUnique({
          where: { id: credential.id },
          select: API_TOKEN_CREDENTIAL_SELECT,
        });
        if (token === null) return false;
        try {
          assertApiTokenUsable(token);
          return true;
        } catch {
          // The refusal itself is the answer: the token cannot act any more.
          return false;
        }
      }
      case 'app_token': {
        const device = await this.prisma.appDevice.findUnique({
          where: { id: credential.id },
          select: { revokedAt: true, user: { select: { disabledAt: true } } },
        });
        return device !== null && device.revokedAt === null && device.user.disabledAt === null;
      }
      default:
        return false;
    }
  }
}
