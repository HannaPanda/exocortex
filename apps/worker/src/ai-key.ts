import { type AiProvider } from '@exocortex/ai';
import {
  AiConnectionSecretUnreadableError,
  parseCredentialKey,
  readAiConnectionSecret,
  resolveStoredAiConnection,
  type StoredAiConnection,
} from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import {
  type AiConnectionProvider,
  type AiConnectionScope,
  type AiRunKeyUnreadableArgs,
  type InferencePrincipal,
  type InferencePurpose,
  type InferenceRefusalCode,
  type InferenceRoutingReason,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

/**
 * Whose provider key pays for a run (issue #52, AP7, ADR-023).
 *
 * The worker is the only process that ever holds a workspace's key in the
 * clear, and only for the length of one provider call: the API stores the
 * ciphertext and never reads it back, and nothing here logs or returns the
 * value anywhere but into the provider it was meant for.
 *
 * The boundary is deliberately "what a run spends". An `AiRun` and the vision
 * companion calls inside it are paid for by the workspace's key when it has
 * one, and so is a page cover drawn for the workspace (issue #252, ADR-090);
 * the deployment-wide machinery around them (search embeddings, memory
 * capture and consolidation) stays on the deployment key, unless the
 * workspace may not use it (`ai.deploymentKeyAllowed`, issue #418, ADR-156):
 * then the workspace's own key pays for that work, or it rests.
 * The vector space is the model's and not the account's, so an index written
 * under two keys is still one index.
 *
 * Since issue #406 (ADR-129) the choice is `resolveInferenceConnection`'s:
 * this file asks it, then reads the one secret it chose. The rules above are
 * the stage 1 policy in `INFERENCE_POLICIES`, written down rather than
 * implied by the order of two lookups.
 *
 * A workspace that has a key of its own is never paid for by the deployment's
 * instead (issue #260, ADR-091). When its stored row cannot be read, because
 * it does not decrypt or because this deployment has no usable encryption key
 * at all, the resolver throws `WorkspaceKeyUnreadableError` and the caller ends
 * its work with that reason. Only a workspace without a row runs on the
 * deployment's key.
 */

export interface ResolvedAiKey {
  apiKey: string;
  /**
   * Whether the key above is not the deployment's: a workspace's own, or
   * since issue #406 the person's own. Recorded on the run.
   */
  usedOwnKey: boolean;
  /**
   * The connection that was chosen (issue #406): ids and scope only, for the
   * run's timeline and its diagnosis. Absent from test doubles written before
   * stage 2, which read as a deployment or workspace key.
   */
  connection?: ChosenConnection;
}

/** What a run may record about the connection that pays for it. Never the key. */
export interface ChosenConnection {
  id: string;
  scope: AiConnectionScope;
  provider: string;
  ownerUserId: string | null;
  /** `explicit` when the person's order or the run's pin named it, `policy` otherwise. */
  reason: 'explicit' | 'policy';
}

/**
 * Who paid for one call, as `ai_run` records it (issue #406, stage 4): the
 * connection, its scope (who carries the cost) and why it was chosen. Never
 * the key, never a hint of it.
 */
export interface RunBilling {
  connectionId: string;
  scope: AiConnectionScope;
  reason: InferenceRoutingReason;
}

/** The billing a chosen connection stands for; `null` when nothing was chosen. */
export function billingOf(connection: ChosenConnection | null | undefined): RunBilling | null {
  if (connection === null || connection === undefined) return null;
  return { connectionId: connection.id, scope: connection.scope, reason: connection.reason };
}

/** The three `ai_run` columns for a billing; all null when no connection paid. */
export function billingColumns(billing: RunBilling | null): {
  connectionId: string | null;
  billingScope: AiConnectionScope | null;
  routingReason: InferenceRoutingReason | null;
} {
  return {
    connectionId: billing?.connectionId ?? null,
    billingScope: billing?.scope ?? null,
    routingReason: billing?.reason ?? null,
  };
}

/** The error code of a run refused for a workspace key it cannot read (issue #260). */
export const AI_KEY_UNREADABLE = 'ai_key_unreadable';

/** Whether the environment holds a key behind the deployment's OpenRouter connection. */
export function hasDeploymentKey(env: Pick<WorkerEnv, 'OPENROUTER_API_KEY'>): boolean {
  return (env.OPENROUTER_API_KEY ?? '').length > 0;
}

/** The resolver's refusal where only the deployment's key could have paid (issue #418). */
const DEPLOYMENT_KEY_REFUSED = 'deployment_key_not_allowed' satisfies InferenceRefusalCode;

/**
 * Whether nothing was asked because somebody has to bring a key first (issue
 * #418). Background work ends quietly on it: nothing failed, and trying again
 * changes nothing until a key is stored.
 */
export function needsOwnKey(error: unknown): boolean {
  return error instanceof AiConnectionRefusedError && error.code === DEPLOYMENT_KEY_REFUSED;
}

/** Why a workspace's own key cannot be read; the run and the cover say which. */
export type WorkspaceKeyUnreadableReason = AiRunKeyUnreadableArgs['reason'];

/**
 * The workspace has a key of its own, and this deployment cannot read it.
 *
 * Thrown rather than answered with the deployment's key: whoever brought a key
 * did so to carry their own costs, and the deployment's operator never agreed
 * to carry them instead. The message names the reason and nothing about the
 * key, so it is safe for the log and the run.
 */
export class WorkspaceKeyUnreadableError extends Error {
  constructor(readonly reason: WorkspaceKeyUnreadableReason) {
    super(
      reason === 'noEncryptionKey'
        ? 'The workspace has its own AI key, but this deployment has no usable CREDENTIAL_ENCRYPTION_KEY to read it'
        : "The workspace's own AI key could not be decrypted with this deployment's CREDENTIAL_ENCRYPTION_KEY",
    );
    this.name = 'WorkspaceKeyUnreadableError';
  }
}

/**
 * The key that pays for `workspaceId`'s work for one purpose. Throws
 * `WorkspaceKeyUnreadableError` for a stored key that cannot be read and
 * `AiConnectionRefusedError` when the resolver chose nothing.
 */
export type AiKeyResolver = (
  /** The workspace the work belongs to, or `null` for deployment work (issue #406, stage 3). */
  workspaceId: string | null,
  request: AiKeyRequest,
) => Promise<ResolvedAiKey>;

/** What a caller may say about the call it is paying for. */
export interface AiKeyRequest {
  /** What the call is for; decides which scopes may pay (`INFERENCE_POLICIES`). */
  purpose: InferencePurpose;
  /**
   * The provider the model's registry row names. Defaults to `openrouter`,
   * which is what every caller of this resolver asked for before issue #406.
   */
  provider?: AiConnectionProvider;
  /**
   * On whose behalf the call runs (issue #406). A run and what a person asks
   * for carry that person; background work carries `system`; a caller that
   * names nobody is `unattributed`. Neither of the latter two can ever reach a
   * person's connection.
   */
  principal?: InferencePrincipal;
  /** A connection named explicitly: the person's order or the run's pin. */
  connectionId?: string | null;
  /**
   * The scopes this call may use, when they are narrower than the purpose's
   * policy (issue #406, stage 3): an automation in a shared workspace, the
   * companions of a run a workspace or the deployment pays for.
   */
  policy?: readonly AiConnectionScope[];
}

/**
 * A call was refused by the connection resolver for a reason other than an
 * unreadable key: the connection is disabled, revoked, not released for the
 * purpose, or none exists (issue #406). Stage 1 creates none of these states;
 * the error exists so that the first one to appear stops the call instead of
 * reaching for another account.
 */
export class AiConnectionRefusedError extends Error {
  constructor(
    readonly code: InferenceRefusalCode,
    /** The scope the resolver refused at, when there was one. */
    readonly scope: AiConnectionScope | null = null,
    /** The provider the call was for. */
    readonly provider: string = 'openrouter',
    /** The connection the refusal is about, when the principal may know of it. */
    readonly connectionId: string | null = null,
  ) {
    super(`No provider connection may pay for this call (${code})`);
    this.name = 'AiConnectionRefusedError';
  }
}

/**
 * Reading a connection's key once a decision is made, and noting that it paid
 * (issue #406). The resolver above uses both; a run's personal fallbacks use
 * them for each connection that steps in, after the plan chose it.
 */
export interface AiConnectionSecrets {
  /** The key in the clear, for one provider call. Throws `WorkspaceKeyUnreadableError`. */
  read: (connection: StoredAiConnection, context: { workspaceId: string | null }) => string;
  /** Best effort: "when was this last used" is worth a row update, never a failed run. */
  touch: (connection: Pick<StoredAiConnection, 'id' | 'scope'>) => void;
}

export function createAiConnectionSecrets(input: {
  prisma: PrismaClient;
  env: WorkerEnv;
  logger: Logger;
}): AiConnectionSecrets {
  // The environment a deployment connection may name (`SYSTEM_CREDENTIAL_REFS`).
  // Read once at boot like the rest of the worker's environment.
  const environment: Readonly<Record<string, string | undefined>> = {
    OPENROUTER_API_KEY: input.env.OPENROUTER_API_KEY,
    CLINE_API_KEY: input.env.CLINE_API_KEY,
  };

  // Parsed once: a malformed `CREDENTIAL_ENCRYPTION_KEY` must not stop the
  // worker from booting. It means no stored key can be read, so the work of
  // a workspace or a person that stored one ends with that reason below.
  let encryptionKey: Buffer | null = null;
  try {
    encryptionKey = parseCredentialKey(input.env.CREDENTIAL_ENCRYPTION_KEY);
  } catch (error: unknown) {
    input.logger.error('Ignoring CREDENTIAL_ENCRYPTION_KEY: it is not usable', error);
  }

  return {
    read(connection, context) {
      try {
        return readAiConnectionSecret({ connection, encryptionKey, environment });
      } catch (error: unknown) {
        if (!(error instanceof AiConnectionSecretUnreadableError)) throw error;
        // A rotated or damaged row, or no encryption key at all. Falling back
        // to the deployment key would keep the work answering on somebody
        // else's account (ADR-023 did that until issue #260); ending it and
        // saying why lets the owner enter the key again. The cipher's error
        // names no part of the secret.
        input.logger.error(
          'Refusing to use the deployment key for a connection with its own key',
          error.reason === 'noEncryptionKey' ? undefined : error,
          {
            workspaceId: context.workspaceId ?? undefined,
            scope: connection.scope,
            reason: error.reason,
          },
        );
        throw new WorkspaceKeyUnreadableError(error.reason);
      }
    },
    touch(connection) {
      if (connection.scope === 'SYSTEM') return;
      void input.prisma.aiProviderConnection
        .update({ where: { id: connection.id }, data: { lastUsedAt: new Date() } })
        .catch((error: unknown) => {
          input.logger.warn('Could not record when a connection was last used', {
            scope: connection.scope,
            reason: error instanceof Error ? error.message : String(error),
          });
        });
    },
  };
}

export function createAiKeyResolver(input: {
  prisma: PrismaClient;
  env: WorkerEnv;
  logger: Logger;
  /** Shared with the caller's own fallback steps; built here when absent. */
  secrets?: AiConnectionSecrets;
}): AiKeyResolver {
  const secrets = input.secrets ?? createAiConnectionSecrets(input);

  return async (workspaceId: string | null, request: AiKeyRequest): Promise<ResolvedAiKey> => {
    // Decided by the one resolver (issue #406, ADR-129), and decided again on
    // every call: the job carried only ids. The connection row is looked up
    // even when nothing could decrypt it: a deployment that lost its
    // encryption key still has to know who brought a key of their own, or
    // every one of them would silently run on the deployment's account
    // (ADR-091). A run carries the person who asked for it (stage 2); every
    // other caller is `unattributed` and never reaches a person's connection.
    const provider = request.provider ?? 'openrouter';
    const { resolution, connection } = await resolveStoredAiConnection(
      input.prisma,
      {
        principal: request.principal ?? { kind: 'unattributed' },
        workspaceId,
        purpose: request.purpose,
        provider,
        connectionId: request.connectionId ?? null,
      },
      request.policy,
    );
    if (!resolution.ok || connection === null) {
      const code = resolution.ok ? 'no_connection' : resolution.code;
      const scope = resolution.ok ? null : resolution.scope;
      const facts = {
        workspaceId: workspaceId ?? undefined,
        purpose: request.purpose,
        provider,
        code,
        scope,
      };
      // A workspace without a key of its own where the deployment's may not be
      // used is a setting at work, not a fault (issue #418).
      if (code === DEPLOYMENT_KEY_REFUSED) {
        input.logger.info('Not making a model call: no own key, and none may step in', facts);
      } else {
        input.logger.error(
          'Refusing a model call: no provider connection may pay for it',
          undefined,
          facts,
        );
      }
      throw new AiConnectionRefusedError(
        code,
        scope,
        provider,
        resolution.ok ? null : resolution.connectionId,
      );
    }

    const apiKey = secrets.read(connection, { workspaceId });
    const chosen: ChosenConnection = {
      id: connection.id,
      scope: connection.scope,
      provider: connection.provider,
      ownerUserId: connection.ownerUserId,
      reason: resolution.reason,
    };
    if (resolution.scope === 'SYSTEM') return { apiKey, usedOwnKey: false, connection: chosen };
    secrets.touch(connection);
    return { apiKey, usedOwnKey: true, connection: chosen };
  };
}

/**
 * Who a run acts for, and what it was queued against (issue #406, stage 2).
 * Ids only, read off the run's own row: the job carried nothing else.
 */
export interface RunIdentity {
  principal: InferencePrincipal;
  /** The person's own connection the API pinned when it queued the run. */
  connectionId?: string | null;
  /** The run's model, which a personal fallback on another provider is translated from. */
  model?: string;
  /** Told when one of the person's own connections steps in for another. */
  onFallback?: (event: ConnectionFallbackEvent) => void;
  /**
   * The scopes the call may use when narrower than the purpose's policy
   * (issue #406, stage 3): an automatic AI column in a shared workspace.
   */
  policy?: readonly AiConnectionScope[];
}

/** One of the person's own connections stepped in (issue #406). Facts only. */
export interface ConnectionFallbackEvent {
  connection: ChosenConnection;
  fromProvider: string;
  status: number | null;
  model: string;
}

/** Why a connection the person ordered did not become a step of the run's fallbacks. */
export type FallbackStepSkip =
  | 'not_found'
  | 'connection_disabled'
  | 'connection_revoked'
  | 'purpose_not_allowed'
  | 'no_equivalent_model'
  | 'unreadable'
  /** The person or the workspace does not allow its provider (issue #406, stage 4). */
  | 'provider_not_allowed';

export interface ResolvedRunProvider {
  provider: AiProvider;
  /**
   * The OpenRouter key the run's companions are paid with (ADR-090). For a
   * run on the person's own connection with no connection of theirs that
   * can serve a companion, its key is empty: every companion built from it
   * (the tool routing question, the second reviewer, a picture described) is
   * then left out rather than paid by somebody else (issue #406, stage 3).
   */
  key: ResolvedAiKey;
  /** OpenRouter with that key; absent when no connection may pay for a companion. */
  openRouter?: AiProvider;
  /** The connection that pays for the run's own turns; absent from older doubles. */
  primary?: ChosenConnection;
  /** The person's own connections that may step in, and the ordered ones that may not. */
  fallbacks?: {
    steps: { connectionId: string; provider: string; model: string }[];
    skipped: { connectionId: string; reason: FallbackStepSkip }[];
    /** Whether the person ordered anything at all for this purpose. */
    ordered: boolean;
  };
}
