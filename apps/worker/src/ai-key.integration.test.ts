import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { encryptCredential } from '@exocortex/auth';
import { loadDotEnv, type WorkerEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  LEGACY_WORKSPACE_KEY_PURPOSE,
  WORKSPACE_CONNECTION_PURPOSES,
} from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import {
  AiConnectionRefusedError,
  createAiKeyResolver,
  WorkspaceKeyUnreadableError,
} from './ai-key';

/**
 * Whose key pays for a run (issue #52, AP7; since issue #406 through the
 * connection resolver, ADR-129), against the real database.
 *
 * The deployment's encryption key is a fixture: proving that the worker reads
 * back what the API stored means holding the key both halves used, and the
 * live deployment's must never be needed to run a test. The provider keys are
 * placeholders that no provider would accept.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'worker-test', level: 'silent' });
const encryptionKey = randomBytes(32);
const workspaceSecret = 'test-workspace-key-0001';
const deploymentSecret = 'test-deployment-key';
const subscriptionSecret = 'test-subscription-key';

function envWith(overrides: Partial<WorkerEnv>): WorkerEnv {
  return {
    OPENROUTER_API_KEY: deploymentSecret,
    CLINE_API_KEY: subscriptionSecret,
    CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString('base64'),
    ...overrides,
  } as unknown as WorkerEnv;
}

let prisma: PrismaClient;
let workspaceId: string;
let otherWorkspaceId: string;
let personId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const [workspace, other, person] = await Promise.all([
    prisma.workspace.create({ data: { name: `AiKey ${suffix}`, slug: `ai-key-${suffix}` } }),
    prisma.workspace.create({ data: { name: `AiKey B ${suffix}`, slug: `ai-key-b-${suffix}` } }),
    prisma.user.create({
      data: { email: `ai-key-${suffix}@exocortex.test`, name: 'Key', emailVerified: true },
    }),
  ]);
  workspaceId = workspace.id;
  otherWorkspaceId = other.id;
  personId = person.id;
});

beforeEach(async () => {
  await prisma.aiProviderConnection.deleteMany({
    where: {
      OR: [{ workspaceId: { in: [workspaceId, otherWorkspaceId] } }, { ownerUserId: personId }],
    },
  });
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: personId } });
  await prisma.$disconnect();
});

/** What the API stores (ADR-129): bound to this workspace and provider. */
async function storeWorkspaceKey(
  secret = workspaceSecret,
  key = encryptionKey,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const record = encryptCredential({
    key,
    purpose: aiConnectionSecretPurpose({
      scope: 'WORKSPACE',
      ownerUserId: null,
      workspaceId,
      provider: 'openrouter',
    }),
    plaintext: secret,
  });
  const row = await prisma.aiProviderConnection.create({
    data: {
      scope: 'WORKSPACE',
      workspaceId,
      provider: 'openrouter',
      label: 'OpenRouter',
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
      secretBinding: 'CONNECTION',
      hint: secret.slice(-4),
      purposes: [...WORKSPACE_CONNECTION_PURPOSES],
      ...overrides,
    },
  });
  return row.id;
}

/** Issue #260: the refusal names its reason and carries neither key. */
async function expectUnreadable(
  attempt: Promise<unknown>,
  reason: WorkspaceKeyUnreadableError['reason'],
): Promise<void> {
  const error = await attempt.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(WorkspaceKeyUnreadableError);
  expect((error as WorkspaceKeyUnreadableError).reason).toBe(reason);
  expect((error as Error).message).not.toContain(workspaceSecret);
  expect((error as Error).message).not.toContain(deploymentSecret);
}

/** Issue #406: a refusal by the resolver, never another account's key. */
async function expectRefused(
  attempt: Promise<unknown>,
  code: AiConnectionRefusedError['code'],
): Promise<void> {
  const error = await attempt.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AiConnectionRefusedError);
  expect((error as AiConnectionRefusedError).code).toBe(code);
  expect((error as Error).message).not.toContain(deploymentSecret);
}

/**
 * A chat asked for by a person with no connection of their own: since stage 2
 * the chat reaches `USER` first, and such a person runs exactly as before.
 */
const chat = { purpose: 'chat', principal: { kind: 'user', userId: 'nobody-of-note' } } as const;

describe('resolving the key for a run', () => {
  it('uses the deployment key when the workspace has none', async () => {
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, chat)).toMatchObject({
      apiKey: deploymentSecret,
      usedOwnKey: false,
    });
  });

  it('uses the workspace key when it has one', async () => {
    await storeWorkspaceKey();
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, chat)).toMatchObject({
      apiKey: workspaceSecret,
      usedOwnKey: true,
    });
  });

  it('records when the workspace key was last used', async () => {
    const id = await storeWorkspaceKey();
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    await resolve(workspaceId, chat);

    // The update is fired without being awaited, so the assertion waits for the
    // row rather than for a promise the caller never held.
    await expect
      .poll(async () =>
        (
          await prisma.aiProviderConnection.findUniqueOrThrow({ where: { id } })
        ).lastUsedAt?.getTime(),
      )
      .toBeGreaterThan(0);
  });

  it('refuses rather than paying with the deployment key when this deployment cannot decrypt at all', async () => {
    await storeWorkspaceKey();
    const resolve = createAiKeyResolver({
      prisma,
      env: envWith({ CREDENTIAL_ENCRYPTION_KEY: undefined }),
      logger,
    });
    await expectUnreadable(resolve(workspaceId, chat), 'noEncryptionKey');
  });

  it('refuses rather than paying with the deployment key when a stored key cannot be decrypted', async () => {
    await storeWorkspaceKey(workspaceSecret, randomBytes(32));
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    await expectUnreadable(resolve(workspaceId, chat), 'undecryptable');
  });

  it('boots with an unusable encryption key instead of throwing, and refuses per workspace', async () => {
    await storeWorkspaceKey();
    const resolve = createAiKeyResolver({
      prisma,
      env: envWith({ CREDENTIAL_ENCRYPTION_KEY: 'far-too-short' }),
      logger,
    });
    await expectUnreadable(resolve(workspaceId, chat), 'noEncryptionKey');
  });

  it('still pays with the deployment key for a workspace without a key, whatever the encryption key', async () => {
    const resolve = createAiKeyResolver({
      prisma,
      env: envWith({ CREDENTIAL_ENCRYPTION_KEY: undefined }),
      logger,
    });
    expect(await resolve(workspaceId, chat)).toMatchObject({
      apiKey: deploymentSecret,
      usedOwnKey: false,
    });
  });
});

describe('the connection resolver behind it (issue #406)', () => {
  it('reads a key carried over from workspace_credential under its old binding', async () => {
    const record = encryptCredential({
      key: encryptionKey,
      purpose: LEGACY_WORKSPACE_KEY_PURPOSE,
      plaintext: workspaceSecret,
    });
    await prisma.aiProviderConnection.create({
      data: {
        scope: 'WORKSPACE',
        workspaceId,
        provider: 'openrouter',
        label: 'OpenRouter',
        secretCiphertext: record.ciphertext,
        secretIv: record.iv,
        secretAuthTag: record.authTag,
        secretKeyVersion: record.keyVersion,
        secretBinding: 'LEGACY_PURPOSE',
        purposes: [...WORKSPACE_CONNECTION_PURPOSES],
      },
    });
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, chat)).toMatchObject({
      apiKey: workspaceSecret,
      usedOwnKey: true,
    });
  });

  it("does not decrypt a workspace key copied onto another workspace's row", async () => {
    const id = await storeWorkspaceKey();
    const original = await prisma.aiProviderConnection.findUniqueOrThrow({ where: { id } });
    await prisma.aiProviderConnection.create({
      data: {
        scope: 'WORKSPACE',
        workspaceId: otherWorkspaceId,
        provider: 'openrouter',
        label: 'Copied',
        secretCiphertext: original.secretCiphertext,
        secretIv: original.secretIv,
        secretAuthTag: original.secretAuthTag,
        secretKeyVersion: original.secretKeyVersion,
        secretBinding: 'CONNECTION',
        purposes: [...WORKSPACE_CONNECTION_PURPOSES],
      },
    });
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    await expectUnreadable(resolve(otherWorkspaceId, chat), 'undecryptable');
  });

  it.each([
    ['DISABLED', 'connection_disabled'],
    ['REVOKED', 'connection_revoked'],
  ] as const)(
    'refuses a %s workspace connection instead of paying with the deployment key',
    async (status, code) => {
      await storeWorkspaceKey(workspaceSecret, encryptionKey, { status });
      const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
      await expectRefused(resolve(workspaceId, chat), code);
    },
  );

  it('stops a job queued before the connection was switched off', async () => {
    const id = await storeWorkspaceKey();
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    // Enqueued: the payload holds the workspace id and nothing else. Between
    // enqueue and execution the owner switches the connection off.
    await prisma.aiProviderConnection.update({ where: { id }, data: { status: 'DISABLED' } });
    await expectRefused(resolve(workspaceId, chat), 'connection_disabled');
  });

  it('refuses a purpose the workspace connection is not released for', async () => {
    await storeWorkspaceKey(workspaceSecret, encryptionKey, { purposes: ['chat'] });
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    await expectRefused(
      resolve(workspaceId, { purpose: 'image', principal: chat.principal }),
      'purpose_not_allowed',
    );
  });

  it("keeps a deployment purpose on the deployment's key where a workspace has its own", async () => {
    await storeWorkspaceKey();
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, { purpose: 'embedding' })).toMatchObject({
      apiKey: deploymentSecret,
      usedOwnKey: false,
    });
  });

  it("pays a subscription run with the deployment's subscription key, as before", async () => {
    await storeWorkspaceKey();
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, { ...chat, provider: 'cline' })).toMatchObject({
      apiKey: subscriptionSecret,
      usedOwnKey: false,
    });
  });

  it("never uses a person's own connection for a call that does not carry that person", async () => {
    const record = encryptCredential({
      key: encryptionKey,
      purpose: aiConnectionSecretPurpose({
        scope: 'USER',
        ownerUserId: personId,
        workspaceId: null,
        provider: 'openrouter',
      }),
      plaintext: 'test-personal-key-0001',
    });
    await prisma.aiProviderConnection.create({
      data: {
        scope: 'USER',
        ownerUserId: personId,
        provider: 'openrouter',
        label: 'Privat',
        secretCiphertext: record.ciphertext,
        secretIv: record.iv,
        secretAuthTag: record.authTag,
        secretKeyVersion: record.keyVersion,
        secretBinding: 'CONNECTION',
        purposes: [...WORKSPACE_CONNECTION_PURPOSES],
      },
    });
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, chat)).toMatchObject({
      apiKey: deploymentSecret,
      usedOwnKey: false,
    });
  });
});

describe("a person's own connections (issue #406, stage 2)", () => {
  /** What the API stores for a person (ADR-129): bound to the person and the provider. */
  async function storePersonalKey(
    ownerUserId: string,
    provider: 'openrouter' | 'synthetic',
    secret: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const record = encryptCredential({
      key: encryptionKey,
      purpose: aiConnectionSecretPurpose({
        scope: 'USER',
        ownerUserId,
        workspaceId: null,
        provider,
      }),
      plaintext: secret,
    });
    const row = await prisma.aiProviderConnection.create({
      data: {
        scope: 'USER',
        ownerUserId,
        provider,
        label: 'Privat',
        secretCiphertext: record.ciphertext,
        secretIv: record.iv,
        secretAuthTag: record.authTag,
        secretKeyVersion: record.keyVersion,
        secretBinding: 'CONNECTION',
        purposes: ['chat'],
        ...overrides,
      },
    });
    return row.id;
  }

  let otherPersonId: string;
  beforeAll(async () => {
    const other = await prisma.user.create({
      data: {
        email: `ai-key-other-${Date.now().toString(36)}@exocortex.test`,
        name: 'Other',
        emailVerified: true,
      },
    });
    otherPersonId = other.id;
  });
  beforeEach(async () => {
    await prisma.aiProviderConnection.deleteMany({ where: { ownerUserId: otherPersonId } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: otherPersonId } });
  });

  const asPerson = (userId: string) =>
    ({ purpose: 'chat', principal: { kind: 'user', userId } }) as const;

  it("pays the person's chat with their own key, ahead of the workspace's", async () => {
    await storeWorkspaceKey();
    const id = await storePersonalKey(personId, 'openrouter', 'test-personal-key-0001');
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(await resolve(workspaceId, asPerson(personId))).toMatchObject({
      apiKey: 'test-personal-key-0001',
      usedOwnKey: true,
      connection: { id, scope: 'USER', ownerUserId: personId },
    });
  });

  it('never lets another person use it, not even by naming its id', async () => {
    const id = await storePersonalKey(personId, 'openrouter', 'test-personal-key-0001');
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    // By policy the other person gets the deployment's key, never this one.
    expect(await resolve(workspaceId, asPerson(otherPersonId))).toMatchObject({
      apiKey: deploymentSecret,
      usedOwnKey: false,
    });
    // Naming it is answered exactly like a connection that does not exist.
    await expectRefused(
      resolve(workspaceId, { ...asPerson(otherPersonId), connectionId: id }),
      'connection_not_found',
    );
  });

  it("never serves a Synthetic model from somebody else's subscription", async () => {
    await storePersonalKey(personId, 'synthetic', 'test-synthetic-key-0001');
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    expect(
      await resolve(workspaceId, { ...asPerson(personId), provider: 'synthetic' }),
    ).toMatchObject({ apiKey: 'test-synthetic-key-0001', usedOwnKey: true });
    await expectRefused(
      resolve(workspaceId, { ...asPerson(otherPersonId), provider: 'synthetic' }),
      'no_connection',
    );
  });

  it('refuses a run whose connection was switched off while it waited', async () => {
    const id = await storePersonalKey(personId, 'openrouter', 'test-personal-key-0001');
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    // Queued against the connection ...
    await resolve(workspaceId, { ...asPerson(personId), connectionId: id });
    // ... switched off before the worker reached it.
    await prisma.aiProviderConnection.update({ where: { id }, data: { status: 'DISABLED' } });
    await expectRefused(
      resolve(workspaceId, { ...asPerson(personId), connectionId: id }),
      'connection_disabled',
    );
    // Without the pin the person's switched-off connection still stops the chat.
    await expectRefused(resolve(workspaceId, asPerson(personId)), 'connection_disabled');
  });

  it("refuses a run whose connection was deleted while it waited, never the deployment's key", async () => {
    const id = await storePersonalKey(personId, 'openrouter', 'test-personal-key-0001');
    await prisma.aiProviderConnection.delete({ where: { id } });
    const resolve = createAiKeyResolver({ prisma, env: envWith({}), logger });
    await expectRefused(
      resolve(workspaceId, { ...asPerson(personId), connectionId: id }),
      'connection_not_found',
    );
  });
});
