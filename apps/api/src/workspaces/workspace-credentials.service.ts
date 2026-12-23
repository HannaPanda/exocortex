import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canManageWorkspaceCredentials,
  credentialHint,
  encryptCredential,
  parseCredentialKey,
  WorkspaceAccessService,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  type SetWorkspaceCredentialRequest,
  WORKSPACE_CONNECTION_PURPOSES,
  WORKSPACE_CREDENTIAL_PURPOSES,
  type WorkspaceCredential,
  type WorkspaceCredentialListResponse,
  type WorkspaceCredentialPurpose,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { API_ENV } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

/** Which connection provider each purpose of the #52 route stands for. */
const PROVIDER_OF_PURPOSE: Readonly<Record<WorkspaceCredentialPurpose, 'openrouter'>> = {
  AI_OPENROUTER: 'openrouter',
};

const PROVIDER_LABELS: Readonly<Record<'openrouter', string>> = { openrouter: 'OpenRouter' };

function credentialPurposeOf(provider: string): WorkspaceCredentialPurpose | null {
  return (
    WORKSPACE_CREDENTIAL_PURPOSES.find((purpose) => PROVIDER_OF_PURPOSE[purpose] === provider) ??
    null
  );
}

/**
 * A workspace's own provider keys (issue #52, AP7, ADR-023).
 *
 * Since issue #406 (ADR-129) a workspace key is a `WORKSPACE` row of
 * `ai_provider_connection`; this service keeps the route and the wire contract
 * of #52 unchanged and maps its one purpose, `AI_OPENROUTER`, onto the
 * workspace's OpenRouter connection.
 *
 * The one rule this service exists to keep: a stored secret never travels back
 * out. Reads answer with `configured`, `hint` and two timestamps; the
 * plaintext is decrypted in the worker alone, once per run, immediately before
 * the provider call. Nothing in the API ever needs it, so nothing in the API
 * ever reads it.
 */
@Injectable()
export class WorkspaceCredentialsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    private readonly access: WorkspaceAccessService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The deployment key, or `null` when this deployment has none.
   *
   * Parsed on every call rather than cached at boot on purpose: parsing a
   * 32-byte base64 string costs nothing, and a misconfigured key must surface
   * as a failed save in the form rather than as a process that refused to
   * start (R2).
   */
  private encryptionKey(): Buffer | null {
    return parseCredentialKey(this.env.CREDENTIAL_ENCRYPTION_KEY);
  }

  private requireEncryptionKey(): Buffer {
    const key = this.encryptionKey();
    if (key === null) {
      throw new AppError(
        'credential_storage_unavailable',
        'This deployment has no CREDENTIAL_ENCRYPTION_KEY, so credentials cannot be stored',
      );
    }
    return key;
  }

  async list(workspaceId: string, actorUserId: string): Promise<WorkspaceCredentialListResponse> {
    const role = await this.access.findRole(workspaceId, actorUserId);
    assertPolicy(canManageWorkspaceCredentials(role));

    const rows = (
      await this.prisma.aiProviderConnection.findMany({
        where: { scope: 'WORKSPACE', workspaceId },
        select: { provider: true, hint: true, updatedAt: true, lastUsedAt: true },
      })
    ).flatMap((row) => {
      const purpose = credentialPurposeOf(row.provider);
      return purpose === null ? [] : [{ ...row, purpose }];
    });

    // Every purpose is listed, configured or not: the form draws one row per
    // purpose, and an absent row is a state it has to show ("not stored"), not
    // an entry it has to invent.
    const credentials: WorkspaceCredential[] = WORKSPACE_CREDENTIAL_PURPOSES.map((purpose) => {
      const row = rows.find((candidate) => candidate.purpose === purpose);
      return {
        purpose,
        configured: row !== undefined,
        hint: row?.hint ?? '',
        updatedAt: row?.updatedAt.toISOString() ?? null,
        lastUsedAt: row?.lastUsedAt?.toISOString() ?? null,
      };
    });

    const settings = await this.settings.getForWorkspace(workspaceId);
    return {
      credentials,
      available: this.encryptionKey() !== null,
      deploymentKeyAllowed: settings['ai.deploymentKeyAllowed'],
    };
  }

  async set(input: {
    workspaceId: string;
    actorUserId: string;
    purpose: WorkspaceCredentialPurpose;
    request: SetWorkspaceCredentialRequest;
  }): Promise<WorkspaceCredentialListResponse> {
    const role = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canManageWorkspaceCredentials(role));
    const key = this.requireEncryptionKey();

    const provider = PROVIDER_OF_PURPOSE[input.purpose];
    const secret = input.request.secret.trim();
    // Bound to this workspace and provider (ADR-129): the ciphertext copied
    // onto another workspace's row does not decrypt there.
    const record = encryptCredential({
      key,
      purpose: aiConnectionSecretPurpose({
        scope: 'WORKSPACE',
        ownerUserId: null,
        workspaceId: input.workspaceId,
        provider,
      }),
      plaintext: secret,
    });
    const hint = credentialHint(secret);
    const secretColumns = {
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
      secretBinding: 'CONNECTION' as const,
    };

    await this.prisma.$transaction(async (tx) => {
      // One connection per workspace and provider (a partial unique index the
      // schema cannot declare, so no `upsert`): replacing a key updates the
      // row, and two saves racing each other end with one of them refused.
      const existing = await tx.aiProviderConnection.findFirst({
        where: { scope: 'WORKSPACE', workspaceId: input.workspaceId, provider },
        select: { id: true },
      });
      if (existing === null) {
        await tx.aiProviderConnection.create({
          data: {
            scope: 'WORKSPACE',
            workspaceId: input.workspaceId,
            provider,
            label: PROVIDER_LABELS[provider],
            ...secretColumns,
            hint,
            purposes: [...WORKSPACE_CONNECTION_PURPOSES],
            createdById: input.actorUserId,
          },
        });
      } else {
        await tx.aiProviderConnection.update({
          where: { id: existing.id },
          // `lastUsedAt` is cleared with the value it belonged to: a new key
          // has not paid for anything yet, and carrying the old date over
          // would say it had. Storing a key is also what switches a disabled
          // connection back on; there is no other way to do so before stage 2.
          data: {
            ...secretColumns,
            hint,
            createdById: input.actorUserId,
            lastUsedAt: null,
            purposes: [...WORKSPACE_CONNECTION_PURPOSES],
            status: 'ACTIVE',
            statusChangedAt: null,
          },
        });
      }

      await this.outbox.writeAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: 'workspace.credential.set',
        targetType: 'workspace_credential',
        targetId: input.purpose,
        correlationId: 'workspace-credential-set',
        // The hint and nothing else. An audit row is read by more people than
        // the form is, and it outlives the credential.
        metadata: { purpose: input.purpose, hint },
      });
    });

    return this.list(input.workspaceId, input.actorUserId);
  }

  async remove(input: {
    workspaceId: string;
    actorUserId: string;
    purpose: WorkspaceCredentialPurpose;
  }): Promise<WorkspaceCredentialListResponse> {
    const role = await this.access.findRole(input.workspaceId, input.actorUserId);
    assertPolicy(canManageWorkspaceCredentials(role));

    await this.prisma.$transaction(async (tx) => {
      // `deleteMany`, so removing a key that is not there is a no-op rather
      // than a 404: the button says "remove", and the state afterwards is the
      // same either way.
      const { count } = await tx.aiProviderConnection.deleteMany({
        where: {
          scope: 'WORKSPACE',
          workspaceId: input.workspaceId,
          provider: PROVIDER_OF_PURPOSE[input.purpose],
        },
      });
      if (count === 0) return;

      await this.outbox.writeAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: 'workspace.credential.removed',
        targetType: 'workspace_credential',
        targetId: input.purpose,
        correlationId: 'workspace-credential-remove',
        metadata: { purpose: input.purpose },
      });
    });

    return this.list(input.workspaceId, input.actorUserId);
  }
}
