import {
  type AiConnectionScope,
  aiConnectionSecretPurpose,
  type AiConnectionStatus,
  type BackgroundInferencePurpose,
  type InferenceConnectionCandidate,
  type InferenceResolution,
  type InferenceResolutionRequest,
  LEGACY_WORKSPACE_KEY_PURPOSE,
  type PersonalRoutePurpose,
  PROVIDER_ALLOW_SETTINGS,
  type ProviderAllowlist,
  providerAllowlistOf,
  resolveInferenceConnection,
  resolveSettings,
  routeConnectionFor,
  SYSTEM_CREDENTIAL_REFS,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { CredentialCipherError, decryptCredential, parseCredentialKey } from './credential-cipher';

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

const RULE_KEYS: readonly string[] = [
  ...Object.values(PROVIDER_ALLOW_SETTINGS),
  'ai.deploymentKeyAllowed',
];

/** What stands above any choice of connection for one call. */
export interface InferenceRules {
  allowlist: ProviderAllowlist;
  /** `ai.deploymentKeyAllowed` for the call's workspace, or the deployment's own for a call of none. */
  deploymentKeyAllowed: boolean;
}

/**
 * The rules one call stands under: the providers it may reach (issue #406,
 * stage 4), which is the list of the person it runs for and the list of the
 * workspace whose content it carries, and whether the deployment's key may pay
 * for it (issue #418).
 * Read on every call, like the connections, so a provider switched off stops
 * the next call, a job that waited included. A call that carries no person
 * (`system`, `unattributed`) has no person's list; one of no workspace has no
 * workspace's list beyond the deployment's own switches.
 */
export async function loadInferenceRules(
  prisma: PrismaClient,
  request: Pick<InferenceResolutionRequest, 'principal' | 'workspaceId'>,
): Promise<InferenceRules> {
  const [user, rows, workspaceRows] = await Promise.all([
    request.principal.kind === 'user'
      ? prisma.user.findUnique({
          where: { id: request.principal.userId },
          select: { aiProviderAllowlist: true },
        })
      : null,
    prisma.setting.findMany({
      where: { key: { in: [...RULE_KEYS] } },
      select: { key: true, value: true },
    }),
    request.workspaceId === null
      ? []
      : prisma.workspaceSetting.findMany({
          where: { workspaceId: request.workspaceId, key: { in: [...RULE_KEYS] } },
          select: { key: true, value: true },
        }),
  ]);
  // Only these switches are read, so every other key resolves to its
  // default here; the clamp (`SETTING_CEILINGS`) keeps a workspace from
  // allowing what the deployment switched off.
  const { settings } = resolveSettings({ rows, workspaceRows });
  return {
    allowlist: providerAllowlistOf({
      person: user?.aiProviderAllowlist ?? null,
      workspace: settings,
    }),
    deploymentKeyAllowed: settings['ai.deploymentKeyAllowed'],
  };
}

/** The provider half of `loadInferenceRules`, for a choice among a person's own connections. */
export async function loadProviderAllowlist(
  prisma: PrismaClient,
  request: Pick<InferenceResolutionRequest, 'principal' | 'workspaceId'>,
): Promise<ProviderAllowlist> {
  return (await loadInferenceRules(prisma, request)).allowlist;
}

/**
 * Which workspace a hosted embedding call is made for (issue #406, stage 4;
 * issue #418), or `null` when it may not be made: every workspace whose
 * content or question it carries has to allow the provider and have somebody
 * to pay. One of them pays; where one of them refuses the deployment's key,
 * that is the one asked for, so the deployment's key never sees its question.
 * `deploymentKeyPresent`: whether the environment holds a key behind the
 * deployment's connection; the row alone does not say so.
 */
export async function embeddingWorkspaceFor(
  prisma: PrismaClient,
  workspaceIds: readonly string[],
  deploymentKeyPresent: boolean,
): Promise<string | null> {
  let chosen: string | null = null;
  let onOwnKey = false;
  for (const workspaceId of workspaceIds) {
    const { resolution } = await resolveStoredAiConnection(prisma, {
      principal: { kind: 'system' },
      workspaceId,
      purpose: 'embedding',
      provider: 'openrouter',
    });
    if (!resolution.ok || (resolution.scope === 'SYSTEM' && !deploymentKeyPresent)) return null;
    if (chosen === null || (!onOwnKey && resolution.scope === 'WORKSPACE')) {
      chosen = workspaceId;
      onOwnKey = resolution.scope === 'WORKSPACE';
    }
  }
  return chosen;
}

/**
 * The workspaces whose pages get no hosted vector, for a query over the whole
 * deployment that has to leave them out: the provider may not see them, or
 * nobody may pay. The same resolver, with everything loaded once.
 */
export async function workspacesWithoutEmbedding(
  prisma: PrismaClient,
  deploymentKeyPresent: boolean,
): Promise<string[]> {
  const select = { key: true, value: true } as const;
  const where = { key: { in: [...RULE_KEYS] } };
  const [rows, workspaces, connections] = await Promise.all([
    prisma.setting.findMany({ where, select }),
    prisma.workspace.findMany({ select: { id: true, settings: { where, select } } }),
    prisma.aiProviderConnection.findMany({
      where: { provider: 'openrouter', scope: { in: ['SYSTEM', 'WORKSPACE'] } },
      select: CONNECTION_SELECT,
    }),
  ]);
  const shared = connections.filter((connection) => connection.workspaceId === null);
  const own = new Map<string, StoredAiConnection[]>();
  for (const connection of connections) {
    if (connection.workspaceId === null) continue;
    own.set(connection.workspaceId, [...(own.get(connection.workspaceId) ?? []), connection]);
  }
  return workspaces
    .filter(({ id, settings: workspaceRows }) => {
      const { settings } = resolveSettings({ rows, workspaceRows });
      const resolution = resolveInferenceConnection({
        request: {
          principal: { kind: 'system' },
          workspaceId: id,
          purpose: 'embedding',
          provider: 'openrouter',
        },
        candidates: [...shared, ...(own.get(id) ?? [])],
        allowlist: providerAllowlistOf({ person: null, workspace: settings }),
        deploymentKeyAllowed: settings['ai.deploymentKeyAllowed'],
      });
      return !resolution.ok || (resolution.scope === 'SYSTEM' && !deploymentKeyPresent);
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
  const [candidates, rules] = await Promise.all([
    loadAiConnectionCandidates(prisma, request),
    loadInferenceRules(prisma, request),
  ]);
  const resolution = resolveInferenceConnection({ request, candidates, policy, ...rules });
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
 * The key that pays for background work nobody asked for in person (issue
 * #406, stage 3): the checkpoint summary, the API's query embeddings.
 *
 * Asked through the resolver as `system`, so a person's connection is out of
 * reach whatever the purpose's policy says, and a connection that was switched
 * off stops the call. The deployment's connection pays; where its key may not
 * be used for the workspace (issue #418), the workspace's own does, or the
 * call is refused. Resolved again on every call.
 */
export async function resolveBackgroundSecret(
  prisma: PrismaClient,
  input: {
    purpose: BackgroundInferencePurpose;
    provider: string;
    environment: Readonly<Record<string, string | undefined>>;
    /** `CREDENTIAL_ENCRYPTION_KEY` as the environment holds it; read only for a stored key. */
    credentialKey: string | undefined;
    /** The workspace whose content the call carries, `null` only when it carries none. */
    workspaceId: string | null;
  },
): Promise<{ apiKey: string; ownKey: boolean }> {
  const { resolution, connection } = await resolveStoredAiConnection(prisma, {
    principal: { kind: 'system' },
    workspaceId: input.workspaceId,
    purpose: input.purpose,
    provider: input.provider,
  });
  if (!resolution.ok || connection === null) {
    throw new InferenceConnectionRefusedError(
      resolution.ok ? 'no_connection' : resolution.code,
      input.purpose,
      input.provider,
    );
  }
  // Parsed only where it is needed: a malformed key must not stop the calls the
  // deployment's own connection pays, which hold nothing to decrypt.
  const encryptionKey =
    connection.credentialRef === null ? parseCredentialKey(input.credentialKey) : null;
  const { environment } = input;
  return {
    apiKey: readAiConnectionSecret({ connection, encryptionKey, environment }),
    ownKey: connection.scope !== 'SYSTEM',
  };
}
