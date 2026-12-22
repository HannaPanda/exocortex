import {
  type AiConnectionScope,
  aiConnectionSecretPurpose,
  type AiConnectionStatus,
  type InferenceConnectionCandidate,
  type InferenceResolution,
  type InferenceResolutionRequest,
  LEGACY_WORKSPACE_KEY_PURPOSE,
  type PersonalRoutePurpose,
  PROVIDER_ALLOW_SETTINGS,
  type ProviderAllowlist,
  providerAllowlistOf,
  providerRefusedBy,
  resolveInferenceConnection,
  resolveSettings,
  routeConnectionFor,
  SYSTEM_CREDENTIAL_REFS,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { CredentialCipherError, decryptCredential } from './credential-cipher';

/**
 * The database half of choosing a provider connection (issue #406, ADR-129).
 *
 * `resolveInferenceConnection` in the contracts decides; this file loads what
 * it decides between and, once it has decided, reads the one secret it chose.
 * The two steps are separate on purpose: the decision needs no secret, so a
 * caller can resolve, record and refuse without ever holding one, and the
 * secret is read only in the process that makes the provider call.
 *
 * A job never carries a key, a connection or a decision: it carries ids, and
 * the worker resolves again when it runs, so a connection disabled or revoked
 * while the job waited stops it.
 */

/** A connection row as the worker needs it: the candidate plus where its secret is. */
export interface StoredAiConnection extends InferenceConnectionCandidate {
  credentialRef: string | null;
  secretCiphertext: string | null;
  secretIv: string | null;
  secretAuthTag: string | null;
  secretKeyVersion: number | null;
  secretBinding: 'LEGACY_PURPOSE' | 'CONNECTION' | null;
}

const CONNECTION_SELECT = {
  id: true,
  scope: true,
  ownerUserId: true,
  workspaceId: true,
  provider: true,
  status: true,
  purposes: true,
  credentialRef: true,
  secretCiphertext: true,
  secretIv: true,
  secretAuthTag: true,
  secretKeyVersion: true,
  secretBinding: true,
} as const;

/**
 * The connections a request could reach: the deployment's, the request's
 * workspace's, and the principal's own. Another person's connection is never
 * loaded, and the resolver checks reach again rather than trusting this
 * query.
 */
export async function loadAiConnectionCandidates(
  prisma: PrismaClient,
  request: Pick<InferenceResolutionRequest, 'principal' | 'workspaceId' | 'provider'>,
): Promise<StoredAiConnection[]> {
  const reach: { scope: AiConnectionScope; workspaceId?: string; ownerUserId?: string }[] = [
    { scope: 'SYSTEM' },
  ];
  if (request.workspaceId !== null) {
    reach.push({ scope: 'WORKSPACE', workspaceId: request.workspaceId });
  }
  if (request.principal.kind === 'user') {
    reach.push({ scope: 'USER', ownerUserId: request.principal.userId });
  }
  const rows = await prisma.aiProviderConnection.findMany({
    where: { provider: request.provider, OR: reach },
    select: CONNECTION_SELECT,
  });
  return rows.map((row) => ({ ...row, status: row.status satisfies AiConnectionStatus }));
}

/**
 * Every connection of one person, whatever the provider (issue #406, stage 2):
 * what their order and their fallbacks are chosen from. Nobody else's row is
 * ever loaded here.
 */
export async function loadUserAiConnections(
  prisma: PrismaClient,
  userId: string,
): Promise<StoredAiConnection[]> {
  const rows = await prisma.aiProviderConnection.findMany({
    where: { scope: 'USER', ownerUserId: userId },
    select: CONNECTION_SELECT,
  });
  return rows.map((row) => ({ ...row, status: row.status satisfies AiConnectionStatus }));
}

/** A person's order for one purpose, first to last; empty when they never set one. */
export async function loadAiConnectionRoute(
  prisma: PrismaClient,
  userId: string,
  purpose: PersonalRoutePurpose,
): Promise<string[]> {
  const row = await prisma.aiConnectionRoute.findUnique({
    where: { userId_purpose: { userId, purpose } },
    select: { connectionIds: true },
  });
  return row?.connectionIds ?? [];
}

/**
 * The person's own connection a chat run should be queued against, or `null`
 * (issue #406, stage 2).
 *
 * Asked by the API when it creates the run, so the run remembers which of the
 * person's connections it was meant for: one switched off or deleted before
 * the worker reaches the run then refuses it, instead of the run quietly
 * moving on to the workspace's or the deployment's key. Decides only; reads
 * no secret. Anything but a person's own connection answers `null`: those are
 * resolved when the run executes, exactly as before.
 */
export async function pinChatConnection(
  prisma: PrismaClient,
  input: { userId: string; workspaceId: string; provider: string },
): Promise<string | null> {
  const [own, route] = await Promise.all([
    loadUserAiConnections(prisma, input.userId),
    loadAiConnectionRoute(prisma, input.userId, 'chat'),
  ]);
  if (!own.some((connection) => connection.provider === input.provider)) return null;
  const { resolution } = await resolveStoredAiConnection(prisma, {
    principal: { kind: 'user', userId: input.userId },
    workspaceId: input.workspaceId,
    purpose: 'chat',
    provider: input.provider,
    connectionId: routeConnectionFor({ route, candidates: own, provider: input.provider }),
  });
  return resolution.ok && resolution.scope === 'USER' ? resolution.connectionId : null;
}

const PROVIDER_ALLOW_KEYS: readonly string[] = Object.values(PROVIDER_ALLOW_SETTINGS);

/**
 * The providers one call may reach (issue #406, stage 4): the list of the
 * person it runs for and the list of the workspace whose content it carries.
 * Read on every call, like the connections, so a provider switched off stops
 * the next call, a job that waited included. A call that carries no person
 * (`system`, `unattributed`) has no person's list; one of no workspace has no
 * workspace's list beyond the deployment's own switches.
 */
export async function loadProviderAllowlist(
  prisma: PrismaClient,
  request: Pick<InferenceResolutionRequest, 'principal' | 'workspaceId'>,
): Promise<ProviderAllowlist> {
  const [user, rows, workspaceRows] = await Promise.all([
    request.principal.kind === 'user'
      ? prisma.user.findUnique({
          where: { id: request.principal.userId },
          select: { aiProviderAllowlist: true },
        })
      : null,
    prisma.setting.findMany({
      where: { key: { in: [...PROVIDER_ALLOW_KEYS] } },
      select: { key: true, value: true },
    }),
    request.workspaceId === null
      ? []
      : prisma.workspaceSetting.findMany({
          where: { workspaceId: request.workspaceId, key: { in: [...PROVIDER_ALLOW_KEYS] } },
          select: { key: true, value: true },
        }),
  ]);
  // Only the three switches are read, so every other key resolves to its
  // default here; the clamp (`SETTING_CEILINGS`) keeps a workspace from
  // allowing what the deployment switched off.
  const { settings } = resolveSettings({ rows, workspaceRows });
  return providerAllowlistOf({ person: user?.aiProviderAllowlist ?? null, workspace: settings });
}

/**
 * Whether a workspace allows `provider` to see its content (issue #406, stage
 * 4), asked by work that carries a workspace's content but no person: the
 * embeddings of its pages and of a search in it. The deployment's switches
 * hold here too.
 */
export async function workspaceAllowsProvider(
  prisma: PrismaClient,
  workspaceId: string,
  provider: string,
): Promise<boolean> {
  const allowlist = await loadProviderAllowlist(prisma, {
    principal: { kind: 'system' },
    workspaceId,
  });
  return providerRefusedBy(allowlist, provider) === null;
}

/**
 * The workspaces whose content `provider` may not see, for a query over the
 * whole deployment that has to leave their pages out.
 */
export async function workspacesRefusingProvider(
  prisma: PrismaClient,
  provider: string,
): Promise<string[]> {
  const select = { key: true, value: true } as const;
  const where = { key: { in: [...PROVIDER_ALLOW_KEYS] } };
  const [rows, workspaces] = await Promise.all([
    prisma.setting.findMany({ where, select }),
    prisma.workspace.findMany({ select: { id: true, settings: { where, select } } }),
  ]);
  return workspaces
    .filter(({ settings: workspaceRows }) => {
      const { settings } = resolveSettings({ rows, workspaceRows });
      const allowlist = providerAllowlistOf({ person: null, workspace: settings });
      return providerRefusedBy(allowlist, provider) !== null;
    })
    .map(({ id }) => id);
}

/** The decision and, when it chose one, the connection row it chose. */
export interface StoredAiConnectionResolution {
  resolution: InferenceResolution;
  connection: StoredAiConnection | null;
}

/**
 * Loads the candidates and the providers the call may reach, and decides.
 * Reads no secret. The provider lists are asked on every call (stage 4).
 */
export async function resolveStoredAiConnection(
  prisma: PrismaClient,
  request: InferenceResolutionRequest,
  policy?: readonly AiConnectionScope[],
): Promise<StoredAiConnectionResolution> {
  const [candidates, allowlist] = await Promise.all([
    loadAiConnectionCandidates(prisma, request),
    loadProviderAllowlist(prisma, request),
  ]);
  const resolution = resolveInferenceConnection({ request, candidates, policy, allowlist });
  const connection = resolution.ok
    ? (candidates.find((candidate) => candidate.id === resolution.connectionId) ?? null)
    : null;
  return { resolution, connection };
}

/** Why a stored secret could not be read. Names no part of it. */
export type AiConnectionSecretUnreadableReason = 'undecryptable' | 'noEncryptionKey';

export class AiConnectionSecretUnreadableError extends Error {
  constructor(readonly reason: AiConnectionSecretUnreadableReason) {
    super(
      reason === 'noEncryptionKey'
        ? 'The connection has a stored key, but this deployment has no usable CREDENTIAL_ENCRYPTION_KEY to read it'
        : "The connection's stored key could not be decrypted with this deployment's CREDENTIAL_ENCRYPTION_KEY",
    );
    this.name = 'AiConnectionSecretUnreadableError';
  }
}

/**
 * The secret of a chosen connection, in the clear, for one provider call.
 *
 * A deployment connection reads the environment variable its row names, and
 * only the one `SYSTEM_CREDENTIAL_REFS` pairs with its provider: the database
 * holds the same rule, and this is the second wall. An empty variable answers
 * with an empty string, which the provider refuses exactly as it did before
 * issue #406 (ADR-083: a missing key fails closed).
 */
export function readAiConnectionSecret(input: {
  connection: StoredAiConnection;
  encryptionKey: Buffer | null;
  environment: Readonly<Record<string, string | undefined>>;
}): string {
  const { connection } = input;
  if (connection.credentialRef !== null) {
    const expected = (SYSTEM_CREDENTIAL_REFS as Readonly<Record<string, string | undefined>>)[
      connection.provider
    ];
    if (connection.scope !== 'SYSTEM' || expected !== connection.credentialRef) {
      throw new CredentialCipherError(
        'A connection names an environment variable that does not belong to its provider',
      );
    }
    return input.environment[connection.credentialRef] ?? '';
  }

  if (
    connection.secretCiphertext === null ||
    connection.secretIv === null ||
    connection.secretAuthTag === null ||
    connection.secretKeyVersion === null
  ) {
    // The check constraint makes this impossible; saying so beats sending an
    // empty bearer token.
    throw new AiConnectionSecretUnreadableError('undecryptable');
  }
  if (input.encryptionKey === null) throw new AiConnectionSecretUnreadableError('noEncryptionKey');

  const purpose =
    connection.secretBinding === 'LEGACY_PURPOSE'
      ? LEGACY_WORKSPACE_KEY_PURPOSE
      : aiConnectionSecretPurpose(connection);
  try {
    return decryptCredential({
      key: input.encryptionKey,
      purpose,
      record: {
        ciphertext: connection.secretCiphertext,
        iv: connection.secretIv,
        authTag: connection.secretAuthTag,
        keyVersion: connection.secretKeyVersion,
      },
    });
  } catch (error: unknown) {
    if (error instanceof CredentialCipherError) {
      throw new AiConnectionSecretUnreadableError('undecryptable');
    }
    throw error;
  }
}

/** No connection may pay for a call; the code is the resolver's (issue #406). Names no secret. */
export class InferenceConnectionRefusedError extends Error {
  constructor(
    readonly code: string,
    readonly purpose: string,
    readonly provider: string,
  ) {
    super(`No provider connection may pay for this ${purpose} call (${code})`);
    this.name = 'InferenceConnectionRefusedError';
  }
}

/**
 * The deployment's key for background work nobody asked for in person (issue
 * #406, stage 3): the checkpoint summary, the API's query embeddings.
 *
 * Asked through the resolver with the principal `system` and nothing but the
 * deployment's scope, so a person's or a workspace's connection is out of
 * reach whatever the purpose's policy says, and a deployment connection that
 * was switched off stops the call. Resolved again on every call; the answer is
 * the environment variable the row names, as before issue #406.
 */
export async function resolveDeploymentSecret(
  prisma: PrismaClient,
  input: {
    purpose: InferenceResolutionRequest['purpose'];
    provider: string;
    environment: Readonly<Record<string, string | undefined>>;
    /**
     * The workspace whose content the call carries (issue #406, stage 4): only
     * its list of allowed providers is asked; the deployment still pays.
     */
    contentWorkspaceId?: string | null;
  },
): Promise<string> {
  const { resolution, connection } = await resolveStoredAiConnection(
    prisma,
    {
      principal: { kind: 'system' },
      workspaceId: input.contentWorkspaceId ?? null,
      purpose: input.purpose,
      provider: input.provider,
    },
    ['SYSTEM'],
  );
  if (!resolution.ok || connection === null) {
    throw new InferenceConnectionRefusedError(
      resolution.ok ? 'no_connection' : resolution.code,
      input.purpose,
      input.provider,
    );
  }
  return readAiConnectionSecret({
    connection,
    encryptionKey: null,
    environment: input.environment,
  });
}
