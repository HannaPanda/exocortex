import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canCreateDocument,
  encryptCredential,
  parseCredentialKey,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type CalendarConnectionCheck,
  checkCalendarConnection,
  DavClient,
  type FetchLike,
} from '@exocortex/calendar';
import { type ApiEnv } from '@exocortex/config';
import {
  type CalendarAccount,
  type CalendarAccountListResponse,
  type CalendarAccountResponse,
  type CalendarAccountSyncResponse,
  type CalendarConnectionCredentials,
  type CalendarConnectionTestResponse,
  calendarSecretPurpose,
  type ConnectCalendarAccountRequest,
  type DeleteCalendarAccountResponse,
  QUEUE_NAMES,
  type UpdateCalendarAccountRequest,
} from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform-tokens';

/** The fetch a person's calendar server is reached through: `createGuardedFetch` in production. */
export const CALENDAR_DAV_FETCH = Symbol('EXOCORTEX_CALENDAR_DAV_FETCH');

/** A check waits this long per request; a person is looking at a spinner. */
const CHECK_TIMEOUT_MS = 15_000;

const ACCOUNT_INCLUDE = {
  workspace: { select: { name: true } },
  links: { orderBy: [{ remoteDisplayName: 'asc' }, { component: 'asc' }] },
} satisfies Prisma.CalendarAccountInclude;

type AccountRow = Prisma.CalendarAccountGetPayload<{ include: typeof ACCOUNT_INCLUDE }>;

/**
 * A person's own calendar accounts (issue #379, ADR-109).
 *
 * Every route answers about the caller's own accounts and nobody else's, so
 * there is no role to ask beyond the workspace the mirrors go into. The
 * password goes one way: it is checked against the server, encrypted under
 * owner, address and login, and stored; nothing here ever puts it into an
 * answer, an error or a log line. Changing where it is sent takes the
 * password again, so a session that is not the person's cannot redirect it.
 *
 * The deployment's own account (`credentialRef`) is listed for its owner,
 * because it is their calendar too, and refused for every change: it is
 * configured on the server and stays the fallback it was.
 */
@Injectable()
export class CalendarAccountsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(CALENDAR_DAV_FETCH) private readonly davFetch: FetchLike,
    private readonly access: WorkspaceAccessService,
  ) {}

  async list(userId: string): Promise<CalendarAccountListResponse> {
    const rows = await this.prisma.calendarAccount.findMany({
      where: { userId },
      include: ACCOUNT_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { accounts: rows.map(toAccount) };
  }

  async test(credentials: CalendarConnectionCredentials): Promise<CalendarConnectionTestResponse> {
    return toTestResponse(await this.check(credentials));
  }

  async connect(
    userId: string,
    input: ConnectCalendarAccountRequest,
  ): Promise<CalendarAccountResponse> {
    await this.requireMirrorWorkspace(userId, input.workspaceId);
    const key = this.requireEncryptionKey();
    await this.requireWorkingConnection(input);

    let row: AccountRow;
    try {
      row = await this.prisma.calendarAccount.create({
        data: {
          workspaceId: input.workspaceId,
          userId,
          provider: 'CALDAV',
          displayName: input.displayName ?? new URL(input.baseUrl).host,
          username: input.username,
          baseUrl: input.baseUrl,
          credentialRef: null,
          ...secretColumns(
            key,
            { userId, baseUrl: input.baseUrl, username: input.username },
            input.password,
          ),
        },
        include: ACCOUNT_INCLUDE,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(
          'calendar_account_exists',
          'This login is already connected for that workspace',
        );
      }
      throw error;
    }
    this.logger.info('Calendar account connected', { accountId: row.id, userId });
    await this.enqueueSync(row.id);
    return { account: toAccount(row) };
  }

  async update(
    userId: string,
    accountId: string,
    input: UpdateCalendarAccountRequest,
  ): Promise<CalendarAccountResponse> {
    const current = await this.ownPersonalAccount(userId, accountId);
    const baseUrl = input.baseUrl ?? current.baseUrl;
    const username = input.username ?? current.username;
    if (baseUrl === null) {
      throw new AppError(
        'calendar_account_managed_by_deployment',
        'This account has no address of its own',
      );
    }

    let secret: ReturnType<typeof secretColumns> | null = null;
    if (input.password !== undefined) {
      const key = this.requireEncryptionKey();
      await this.requireWorkingConnection({ baseUrl, username, password: input.password });
      secret = secretColumns(key, { userId, baseUrl, username }, input.password);
    }

    let row: AccountRow;
    try {
      row = await this.prisma.calendarAccount.update({
        where: { id: current.id },
        data: {
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(secret === null ? {} : { baseUrl, username, ...secret, lastError: null }),
        },
        include: ACCOUNT_INCLUDE,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(
          'calendar_account_exists',
          'This login is already connected for that workspace',
        );
      }
      throw error;
    }
    if (secret !== null || input.enabled === true) await this.enqueueSync(row.id);
    return { account: toAccount(row) };
  }

  /**
   * Disconnects an account. The mirror databases stay where they are, as
   * ordinary pages nobody keeps current any more: they may hold notes a
   * person wrote beside the appointments, and deleting somebody's pages is
   * not what "disconnect" promises.
   */
  async disconnect(userId: string, accountId: string): Promise<DeleteCalendarAccountResponse> {
    const current = await this.ownPersonalAccount(userId, accountId);
    await this.prisma.calendarAccount.delete({ where: { id: current.id } });
    this.logger.info('Calendar account disconnected', { accountId: current.id, userId });
    return { deleted: true, keptDocumentIds: current.links.map((link) => link.documentId) };
  }

  /** Asks the worker for a discovery and a pull of this one account now. */
  async sync(userId: string, accountId: string): Promise<CalendarAccountSyncResponse> {
    const current = await this.ownAccount(userId, accountId);
    await this.enqueueSync(current.id);
    return { queued: true };
  }

  // -- helpers ---------------------------------------------------------------

  private async ownAccount(userId: string, accountId: string): Promise<AccountRow> {
    const row = await this.prisma.calendarAccount.findFirst({
      where: { id: accountId, userId },
      include: ACCOUNT_INCLUDE,
    });
    if (row === null) {
      throw new AppError('calendar_account_not_found', 'No calendar account of yours has that id');
    }
    return row;
  }

  private async ownPersonalAccount(userId: string, accountId: string): Promise<AccountRow> {
    const row = await this.ownAccount(userId, accountId);
    if (row.credentialRef !== null) {
      throw new AppError(
        'calendar_account_managed_by_deployment',
        "The deployment's own calendar is configured on the server",
      );
    }
    return row;
  }

  /**
   * The mirrors are created as the person, at the workspace's root, so the
   * person has to be able to create pages there. The memory area is no place
   * for a calendar: it belongs to the agents.
   */
  private async requireMirrorWorkspace(userId: string, workspaceId: string): Promise<void> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canCreateDocument(role));
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { isMemory: true },
    });
    if (workspace?.isMemory === true) {
      throw new AppError('validation_failed', 'A calendar cannot be mirrored into the memory area');
    }
  }

  private requireEncryptionKey(): Buffer {
    const key = parseCredentialKey(this.env.CREDENTIAL_ENCRYPTION_KEY);
    if (key === null) {
      throw new AppError(
        'credential_storage_unavailable',
        'This deployment has no CREDENTIAL_ENCRYPTION_KEY, so a password cannot be stored',
      );
    }
    return key;
  }

  private async requireWorkingConnection(
    credentials: CalendarConnectionCredentials,
  ): Promise<void> {
    const result = await this.check(credentials);
    if (!result.ok) {
      throw new AppError('calendar_connection_failed', 'The calendar server could not be used', {
        problem: result.problem,
      });
    }
  }

  private async check(
    credentials: CalendarConnectionCredentials,
  ): Promise<CalendarConnectionCheck> {
    const dav = new DavClient({
      credentials,
      logger: this.logger,
      fetchImpl: this.davFetch,
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    const result = await checkCalendarConnection(dav);
    if (!result.ok) {
      // The class only. The address is the person's own business, the
      // password never leaves this function's arguments.
      this.logger.info('Calendar connection check failed', { problem: result.problem });
    }
    return result;
  }

  private async enqueueSync(accountId: string): Promise<void> {
    await this.queues.enqueue(QUEUE_NAMES.calendarSync, {
      correlationId: currentCorrelationId(),
      accountId,
      mode: 'discover',
      full: false,
    });
  }
}

function secretColumns(
  key: Buffer,
  binding: { userId: string; baseUrl: string; username: string },
  password: string,
): {
  secretCiphertext: string;
  secretIv: string;
  secretAuthTag: string;
  secretKeyVersion: number;
} {
  const record = encryptCredential({
    key,
    purpose: calendarSecretPurpose(binding),
    plaintext: password,
  });
  return {
    secretCiphertext: record.ciphertext,
    secretIv: record.iv,
    secretAuthTag: record.authTag,
    secretKeyVersion: record.keyVersion,
  };
}

function toTestResponse(result: CalendarConnectionCheck): CalendarConnectionTestResponse {
  return result.ok
    ? { ok: true, problem: null, calendars: result.calendars }
    : { ok: false, problem: result.problem, calendars: [] };
}

/** The answer about one account. Deliberately no secret column in reach. */
function toAccount(row: AccountRow): CalendarAccount {
  return {
    id: row.id,
    source: row.credentialRef === null ? 'personal' : 'deployment',
    provider: row.provider,
    displayName: row.displayName,
    baseUrl: row.baseUrl,
    username: row.username,
    workspaceId: row.workspaceId,
    workspaceName: row.workspace.name,
    enabled: row.enabled,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    calendars: row.links.map((link) => ({
      id: link.id,
      name: link.remoteDisplayName,
      component: link.component === 'VTODO' ? 'VTODO' : 'VEVENT',
      documentId: link.documentId,
      enabled: link.enabled,
      direction: link.direction,
      lastSyncedAt: link.lastSyncedAt?.toISOString() ?? null,
      lastError: link.lastError,
    })),
  };
}
