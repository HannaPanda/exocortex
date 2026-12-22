import { Inject, Injectable } from '@nestjs/common';

import { checkProviderKey } from '@exocortex/ai';
import {
  AiConnectionSecretUnreadableError,
  credentialHint,
  encryptCredential,
  loadAiConnectionRoute,
  parseCredentialKey,
  readAiConnectionSecret,
  type StoredAiConnection,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type AiConnection,
  type AiConnectionListResponse,
  type AiConnectionResponse,
  type AiConnectionRouteResponse,
  aiConnectionSecretPurpose,
  type AiConnectionTestResponse,
  connectionPurposesFor,
  type CreateAiConnectionRequest,
  type DeleteAiConnectionResponse,
  PERSONAL_ROUTE_PURPOSES,
  type PersonalRoutePurpose,
  type SetAiConnectionRouteRequest,
  type TestAiConnectionRequest,
  type UpdateAiConnectionRequest,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';

/** How a key is tried: `checkProviderKey` in production, a double in tests. */
export const AI_PROVIDER_KEY_CHECK = Symbol('EXOCORTEX_AI_PROVIDER_KEY_CHECK');
export type AiProviderKeyCheck = typeof checkProviderKey;

/** The name a connection gets when the person gives none. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  openrouter: 'OpenRouter',
  synthetic: 'Synthetic',
  cline: 'Cline',
  elevenlabs: 'ElevenLabs',
};

const CONNECTION_SELECT = {
  id: true,
  scope: true,
  ownerUserId: true,
  workspaceId: true,
  provider: true,
  label: true,
  status: true,
  purposes: true,
  hint: true,
  createdAt: true,
  updatedAt: true,
  lastUsedAt: true,
  statusChangedAt: true,
  credentialRef: true,
  secretCiphertext: true,
  secretIv: true,
  secretAuthTag: true,
  secretKeyVersion: true,
  secretBinding: true,
} as const;

/** `SessionGuard` gives a run's service token a session id of this shape. */
const SERVICE_SESSION_PREFIX = 'service:';

/** Who is asking, as far as a key is concerned. */
export interface AiConnectionActor {
  userId: string;
  sessionId: string;
}

function toContract(row: {
  id: string;
  provider: string;
  label: string;
  status: AiConnection['status'];
  hint: string;
  purposes: string[];
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt: Date | null;
  statusChangedAt: Date | null;
}): AiConnection {
  return {
    id: row.id,
    provider: row.provider as AiConnection['provider'],
    label: row.label,
    status: row.status,
    hint: row.hint,
    purposes: [...row.purposes],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
  };
}

/**
 * A person's own AI provider connections (issue #406, stage 2, ADR-129).
 *
 * Every route answers about the caller's own connections and nobody else's:
 * the query carries `ownerUserId = caller`, so another person's id reads
 * exactly like one that does not exist, whatever role the caller holds. No
 * workspace is asked, because a key is a person's.
 *
 * The secret goes one way. It is encrypted under scope, owner and provider
 * and stored; no answer has a field for it. It is read back in the clear in
 * exactly two places: the worker, immediately before the provider call it
 * pays for, and the stored-key test here, immediately before the one free
 * check request that the test is. A run of the built-in AI may list, switch,
 * delete and order connections, but never hand in a key or test one: a key in
 * a model's context would sit in a conversation and a provider's logs.
 */
@Injectable()
export class AiConnectionsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(AI_PROVIDER_KEY_CHECK) private readonly checkKey: AiProviderKeyCheck,
  ) {}

  /** Parsed per call: a misconfigured key surfaces as a refused save, never a failed boot. */
  private encryptionKey(): Buffer | null {
    try {
      return parseCredentialKey(this.env.CREDENTIAL_ENCRYPTION_KEY);
    } catch {
      return null;
    }
  }

  private requireEncryptionKey(): Buffer {
    const key = this.encryptionKey();
    if (key === null) {
      throw new AppError(
        'credential_storage_unavailable',
        'This deployment has no usable CREDENTIAL_ENCRYPTION_KEY, so keys cannot be stored',
      );
    }
    return key;
  }

  /** A key comes from a person: at the browser, or through their own token. */
  private assertNotFromRun(actor: AiConnectionActor): void {
    if (actor.sessionId.startsWith(SERVICE_SESSION_PREFIX)) {
      throw new AppError(
        'ai_connection_secret_from_run',
        'A run of the built-in AI cannot hand in or test a provider key',
      );
    }
  }

  private async findOwn(userId: string, connectionId: string) {
    const row = await this.prisma.aiProviderConnection.findFirst({
      where: { id: connectionId, scope: 'USER', ownerUserId: userId },
      select: CONNECTION_SELECT,
    });
    // Another person's connection and a missing one answer alike.
    if (row === null) throw AppError.notFound('AI connection');
    return row;
  }

  private secretColumns(userId: string, provider: string, secret: string) {
    const record = encryptCredential({
      key: this.requireEncryptionKey(),
      purpose: aiConnectionSecretPurpose({
        scope: 'USER',
        ownerUserId: userId,
        workspaceId: null,
        provider,
      }),
      plaintext: secret,
    });
    return {
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
      secretBinding: 'CONNECTION' as const,
      hint: credentialHint(secret),
    };
  }

  async list(userId: string): Promise<AiConnectionListResponse> {
    const [rows, routes] = await Promise.all([
      this.prisma.aiProviderConnection.findMany({
        where: { scope: 'USER', ownerUserId: userId },
        select: CONNECTION_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      Promise.all(
        PERSONAL_ROUTE_PURPOSES.map(async (purpose) => ({
          purpose,
          connectionIds: await loadAiConnectionRoute(this.prisma, userId, purpose),
        })),
      ),
    ]);
    return {
      connections: rows.map(toContract),
      routes,
      available: this.encryptionKey() !== null,
    };
  }

  async create(
    actor: AiConnectionActor,
    request: CreateAiConnectionRequest,
  ): Promise<AiConnectionResponse> {
    this.assertNotFromRun(actor);
    const columns = this.secretColumns(actor.userId, request.provider, request.secret);
    const row = await this.prisma.aiProviderConnection.create({
      data: {
        scope: 'USER',
        ownerUserId: actor.userId,
        provider: request.provider,
        label: request.label ?? PROVIDER_NAMES[request.provider] ?? request.provider,
        ...columns,
        purposes: [...connectionPurposesFor(request.provider)],
        createdById: actor.userId,
      },
      select: CONNECTION_SELECT,
    });
    this.logger.info('Personal AI connection created', {
      connectionId: row.id,
      provider: row.provider,
    });
    return { connection: toContract(row) };
  }

  async update(
    actor: AiConnectionActor,
    connectionId: string,
    request: UpdateAiConnectionRequest,
  ): Promise<AiConnectionResponse> {
    if (request.secret !== undefined) this.assertNotFromRun(actor);
    const existing = await this.findOwn(actor.userId, connectionId);
    if (existing.status === 'REVOKED' && request.status === 'ACTIVE') {
      throw AppError.conflict('A revoked connection stays revoked; create a new one instead');
    }
    const statusChanges = request.status !== undefined && request.status !== existing.status;
    const row = await this.prisma.aiProviderConnection.update({
      where: { id: existing.id },
      data: {
        ...(request.label === undefined ? {} : { label: request.label }),
        ...(statusChanges
          ? {
              status: request.status,
              statusChangedAt: request.status === 'ACTIVE' ? null : new Date(),
            }
          : {}),
        // A new key is a new credential: it has paid for nothing yet.
        ...(request.secret === undefined
          ? {}
          : {
              ...this.secretColumns(actor.userId, existing.provider, request.secret),
              lastUsedAt: null,
            }),
      },
      select: CONNECTION_SELECT,
    });
    return { connection: toContract(row) };
  }

  /**
   * Deletes the connection and takes it out of every order, in one
   * transaction. A run queued against it keeps the id on its row and is
   * refused when the worker reaches it (`connection_not_found`), instead of
   * moving on to the workspace's or the deployment's key.
   */
  async remove(userId: string, connectionId: string): Promise<DeleteAiConnectionResponse> {
    const existing = await this.findOwn(userId, connectionId);
    await this.prisma.$transaction(async (tx) => {
      await tx.aiProviderConnection.delete({ where: { id: existing.id } });
      const routes = await tx.aiConnectionRoute.findMany({
        where: { userId, connectionIds: { has: existing.id } },
        select: { purpose: true, connectionIds: true },
      });
      for (const route of routes) {
        await tx.aiConnectionRoute.update({
          where: { userId_purpose: { userId, purpose: route.purpose } },
          data: { connectionIds: route.connectionIds.filter((id) => id !== existing.id) },
        });
      }
    });
    return { deleted: true, id: existing.id };
  }

  /** Tries a key that is not stored; nothing is kept. */
  async test(
    actor: AiConnectionActor,
    request: TestAiConnectionRequest,
  ): Promise<AiConnectionTestResponse> {
    this.assertNotFromRun(actor);
    return this.checkKey({ provider: request.provider, apiKey: request.secret });
  }

  /**
   * Tries the stored key of one's own connection. The key is decrypted for
   * this one free check request and nothing else, and the answer carries
   * what the provider said, never the key.
   */
  async testStored(
    actor: AiConnectionActor,
    connectionId: string,
  ): Promise<AiConnectionTestResponse> {
    this.assertNotFromRun(actor);
    const row = await this.findOwn(actor.userId, connectionId);
    let apiKey: string;
    try {
      apiKey = readAiConnectionSecret({
        connection: row satisfies StoredAiConnection,
        encryptionKey: this.encryptionKey(),
        environment: {},
      });
    } catch (error: unknown) {
      if (!(error instanceof AiConnectionSecretUnreadableError)) throw error;
      throw new AppError(
        'credential_storage_unavailable',
        'The stored key of this connection cannot be read on this deployment; enter it again',
      );
    }
    return this.checkKey({ provider: row.provider, apiKey });
  }

  /**
   * Sets one purpose's order. Every id must be the caller's own connection,
   * named once; the order may be empty, which means "only the connection
   * that serves the model, and nothing steps in".
   */
  async setRoute(
    userId: string,
    purpose: PersonalRoutePurpose,
    request: SetAiConnectionRouteRequest,
  ): Promise<AiConnectionRouteResponse> {
    const ids = request.connectionIds;
    if (new Set(ids).size !== ids.length) {
      throw new AppError('ai_connection_route_invalid', 'The order names a connection twice');
    }
    const own = await this.prisma.aiProviderConnection.findMany({
      where: {
        scope: 'USER',
        ownerUserId: userId,
        id: { in: [...ids] },
        // One that only speaks answers no chat.
        purposes: { has: purpose },
      },
      select: { id: true },
    });
    if (own.length !== ids.length) {
      throw new AppError(
        'ai_connection_route_invalid',
        'The order names a connection that is not one of your own, or cannot serve this purpose',
      );
    }
    const row = await this.prisma.aiConnectionRoute.upsert({
      where: { userId_purpose: { userId, purpose } },
      create: { userId, purpose, connectionIds: [...ids] },
      update: { connectionIds: [...ids] },
      select: { purpose: true, connectionIds: true },
    });
    return { route: { purpose, connectionIds: row.connectionIds } };
  }
}
