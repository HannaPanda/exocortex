import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { aiConnectionSecretPurpose, LEGACY_WORKSPACE_KEY_PURPOSE } from '@exocortex/contracts';

import {
  AiConnectionSecretUnreadableError,
  readAiConnectionSecret,
  type StoredAiConnection,
} from './ai-connections';
import { encryptCredential } from './credential-cipher';

/**
 * Reading the one secret the resolver chose (issue #406, ADR-129). The
 * values are placeholders that no provider would accept.
 */

const key = randomBytes(32);
const environment = { OPENROUTER_API_KEY: 'test-deployment', CLINE_API_KEY: 'test-subscription' };

function systemRow(overrides: Partial<StoredAiConnection> = {}): StoredAiConnection {
  return {
    id: 'sys',
    scope: 'SYSTEM',
    ownerUserId: null,
    workspaceId: null,
    provider: 'openrouter',
    status: 'ACTIVE',
    purposes: ['chat'],
    credentialRef: 'OPENROUTER_API_KEY',
    secretCiphertext: null,
    secretIv: null,
    secretAuthTag: null,
    secretKeyVersion: null,
    secretBinding: null,
    ...overrides,
  };
}

function storedRow(
  plaintext: string,
  shape: Pick<StoredAiConnection, 'scope' | 'ownerUserId' | 'workspaceId' | 'provider'>,
  binding: 'CONNECTION' | 'LEGACY_PURPOSE' = 'CONNECTION',
  encryptFor = shape,
): StoredAiConnection {
  const record = encryptCredential({
    key,
    purpose:
      binding === 'LEGACY_PURPOSE'
        ? LEGACY_WORKSPACE_KEY_PURPOSE
        : aiConnectionSecretPurpose(encryptFor),
    plaintext,
  });
  return {
    id: 'stored',
    status: 'ACTIVE',
    purposes: ['chat'],
    credentialRef: null,
    secretCiphertext: record.ciphertext,
    secretIv: record.iv,
    secretAuthTag: record.authTag,
    secretKeyVersion: record.keyVersion,
    secretBinding: binding,
    ...shape,
  };
}

const alice = {
  scope: 'USER' as const,
  ownerUserId: 'alice',
  workspaceId: null,
  provider: 'openrouter',
};

describe('a deployment connection', () => {
  it("reads its provider's environment variable", () => {
    expect(
      readAiConnectionSecret({ connection: systemRow(), encryptionKey: null, environment }),
    ).toBe('test-deployment');
    expect(
      readAiConnectionSecret({
        connection: systemRow({ provider: 'cline', credentialRef: 'CLINE_API_KEY' }),
        encryptionKey: null,
        environment,
      }),
    ).toBe('test-subscription');
  });

  it('answers an unset variable with an empty key, which the provider refuses as before', () => {
    expect(
      readAiConnectionSecret({ connection: systemRow(), encryptionKey: null, environment: {} }),
    ).toBe('');
  });

  it("refuses to read a variable that is not its provider's", () => {
    for (const connection of [
      systemRow({ credentialRef: 'S3_SECRET_ACCESS_KEY' }),
      systemRow({ provider: 'cline' }),
      systemRow({ scope: 'USER', ownerUserId: 'alice' }),
    ]) {
      expect(() =>
        readAiConnectionSecret({
          connection,
          encryptionKey: null,
          environment: { ...environment, S3_SECRET_ACCESS_KEY: 'test-storage' },
        }),
      ).toThrow(/does not belong/);
    }
  });
});

describe('a stored secret', () => {
  it('decrypts under the binding it was stored with', () => {
    expect(
      readAiConnectionSecret({
        connection: storedRow('test-personal', alice),
        encryptionKey: key,
        environment,
      }),
    ).toBe('test-personal');
    const legacy = storedRow(
      'test-workspace',
      { scope: 'WORKSPACE', ownerUserId: null, workspaceId: 'w1', provider: 'openrouter' },
      'LEGACY_PURPOSE',
    );
    expect(readAiConnectionSecret({ connection: legacy, encryptionKey: key, environment })).toBe(
      'test-workspace',
    );
  });

  it("does not decrypt on another person's row", () => {
    const copied = storedRow(
      'test-personal',
      { ...alice, ownerUserId: 'bob' },
      'CONNECTION',
      alice,
    );
    expect(() =>
      readAiConnectionSecret({ connection: copied, encryptionKey: key, environment }),
    ).toThrow(AiConnectionSecretUnreadableError);
  });

  it('names why it cannot be read, and nothing of the secret', () => {
    const row = storedRow('test-personal', alice);
    const without = (() => {
      try {
        readAiConnectionSecret({ connection: row, encryptionKey: null, environment });
        return null;
      } catch (error: unknown) {
        return error;
      }
    })();
    expect(without).toMatchObject({ reason: 'noEncryptionKey' });
    expect(() =>
      readAiConnectionSecret({ connection: row, encryptionKey: randomBytes(32), environment }),
    ).toThrow(expect.objectContaining({ reason: 'undecryptable' }));
    expect(String(without)).not.toContain('test-personal');
  });
});
