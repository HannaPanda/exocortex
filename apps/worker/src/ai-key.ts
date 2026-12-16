import {
  AiConnectionSecretUnreadableError,
  parseCredentialKey,
  readAiConnectionSecret,
  resolveStoredAiConnection,
} from '@exocortex/auth';
import { type WorkerEnv } from '@exocortex/config';
import {
  type AiConnectionProvider,
  type AiRunKeyUnreadableArgs,
  type InferencePurpose,
  type InferenceRefusalCode,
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
 * capture and consolidation) stays on the deployment key.
 * Embeddings must, under ADR-020: index and query have to live in one vector
 * space, and two accounts embedding under two keys against one index is the
 * failure that looks exactly like a healthy deployment finding nothing.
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
  /** Whether the key above is the workspace's own. Recorded on the run. */
  usedOwnKey: boolean;
}

/** The error code of a run refused for a workspace key it cannot read (issue #260). */
export const AI_KEY_UNREADABLE = 'ai_key_unreadable';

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
export type AiKeyResolver = (workspaceId: string, request: AiKeyRequest) => Promise<ResolvedAiKey>;

/** What a caller may say about the call it is paying for. */
export interface AiKeyRequest {
  /** What the call is for; decides which scopes may pay (`INFERENCE_POLICIES`). */
  purpose: InferencePurpose;
  /**
   * The provider the model's registry row names. Defaults to `openrouter`,
   * which is what every caller of this resolver asked for before issue #406.
   */
  provider?: AiConnectionProvider;
}

/**
 * A call was refused by the connection resolver for a reason other than an
 * unreadable key: the connection is disabled, revoked, not released for the
 * purpose, or none exists (issue #406). Stage 1 creates none of these states;
 * the error exists so that the first one to appear stops the call instead of
 * reaching for another account.
 */
export class AiConnectionRefusedError extends Error {
  constructor(readonly code: InferenceRefusalCode) {
    super(`No provider connection may pay for this call (${code})`);
    this.name = 'AiConnectionRefusedError';
  }
}

export function createAiKeyResolver(input: {
  prisma: PrismaClient;
  env: WorkerEnv;
  logger: Logger;
}): AiKeyResolver {
  // The environment a deployment connection may name (`SYSTEM_CREDENTIAL_REFS`).
  // Read once at boot like the rest of the worker's environment.
  const environment: Readonly<Record<string, string | undefined>> = {
    OPENROUTER_API_KEY: input.env.OPENROUTER_API_KEY,
    CLINE_API_KEY: input.env.CLINE_API_KEY,
  };

  // Parsed once: a malformed `CREDENTIAL_ENCRYPTION_KEY` must not stop the
  // worker from booting. It means no workspace key can be read, so the work of
  // a workspace that stored one ends with that reason below.
  let encryptionKey: Buffer | null = null;
  try {
    encryptionKey = parseCredentialKey(input.env.CREDENTIAL_ENCRYPTION_KEY);
  } catch (error: unknown) {
    input.logger.error('Ignoring CREDENTIAL_ENCRYPTION_KEY: it is not usable', error);
  }

  return async (workspaceId: string, request: AiKeyRequest): Promise<ResolvedAiKey> => {
    // Decided by the one resolver (issue #406, ADR-129), and decided again on
    // every call: the job carried only ids. The connection row is looked up
    // even when nothing could decrypt it: a deployment that lost its
    // encryption key still has to know which workspaces brought a key of
    // their own, or every one of them would silently run on the deployment's
    // account (ADR-091). Every existing caller is `unattributed` until stage 2
    // carries the person through; no policy reaches a person's connection yet.
    const { resolution, connection } = await resolveStoredAiConnection(input.prisma, {
      principal: { kind: 'unattributed' },
      workspaceId,
      purpose: request.purpose,
      provider: request.provider ?? 'openrouter',
    });
    if (!resolution.ok || connection === null) {
      const code = resolution.ok ? 'no_connection' : resolution.code;
      input.logger.error(
        'Refusing a model call: no provider connection may pay for it',
        undefined,
        {
          workspaceId,
          purpose: request.purpose,
          code,
        },
      );
      throw new AiConnectionRefusedError(code);
    }

    let apiKey: string;
    try {
      apiKey = readAiConnectionSecret({ connection, encryptionKey, environment });
    } catch (error: unknown) {
      if (!(error instanceof AiConnectionSecretUnreadableError)) throw error;
      // A rotated or damaged row, or no encryption key at all. Falling back
      // to the deployment key would keep the workspace answering on somebody
      // else's account (ADR-023 did that until issue #260); ending the work
      // and saying why lets the owner enter the key again. The cipher's error
      // names no part of the secret.
      input.logger.error(
        'Refusing to use the deployment key for a workspace with its own key',
        error.reason === 'noEncryptionKey' ? undefined : error,
        { workspaceId, reason: error.reason },
      );
      throw new WorkspaceKeyUnreadableError(error.reason);
    }

    if (resolution.scope === 'SYSTEM') return { apiKey, usedOwnKey: false };

    // Best-effort, and deliberately not awaited into the run's critical path:
    // "when was this key last used" is worth a row update, never a failed run.
    void input.prisma.aiProviderConnection
      .update({ where: { id: connection.id }, data: { lastUsedAt: new Date() } })
      .catch((error: unknown) => {
        input.logger.warn('Could not record when a workspace key was last used', {
          workspaceId,
          reason: error instanceof Error ? error.message : String(error),
        });
      });

    return { apiKey, usedOwnKey: true };
  };
}
