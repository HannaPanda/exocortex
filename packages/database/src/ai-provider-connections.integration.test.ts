import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { AI_CONNECTION_PROVIDERS, INFERENCE_PURPOSES } from '@exocortex/contracts';

import { createPrismaClient, type PrismaClient } from './client';

/**
 * The shape of `ai_provider_connection` (issue #406, ADR-129), held by the
 * database rather than by the services that write it: who owns a connection,
 * where its secret is, which environment variable a deployment row may name,
 * and the migration that carried the workspace keys over.
 */
loadDotEnv();

let prisma: PrismaClient;
const suffix = Date.now().toString(36);
let workspaceId: string;
let otherWorkspaceId: string;
let userId: string;

const secretColumns = {
  secretCiphertext: 'Y2lwaGVy',
  secretIv: 'aXY=',
  secretAuthTag: 'dGFn',
  secretKeyVersion: 1,
  secretBinding: 'CONNECTION' as const,
};

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  const [workspace, other, user] = await Promise.all([
    prisma.workspace.create({ data: { name: `Conn ${suffix}`, slug: `conn-${suffix}` } }),
    prisma.workspace.create({ data: { name: `Conn B ${suffix}`, slug: `conn-b-${suffix}` } }),
    prisma.user.create({
      data: { email: `conn-${suffix}@exocortex.test`, name: 'Conn', emailVerified: true },
    }),
  ]);
  workspaceId = workspace.id;
  otherWorkspaceId = other.id;
  userId = user.id;
});

afterAll(async () => {
  await prisma.aiProviderConnection.deleteMany({
    where: {
      OR: [{ workspaceId: { in: [workspaceId, otherWorkspaceId] } }, { ownerUserId: userId }],
    },
  });
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

/** What a connection of this provider may be released for. */
function purposesOf(provider: string): (typeof INFERENCE_PURPOSES)[number][] {
  return INFERENCE_PURPOSES.filter(
    (purpose) => (purpose === 'speech') === (provider === 'elevenlabs'),
  );
}

describe('what the migration put in place', () => {
  it("names the deployment's two keys by their environment variables", async () => {
    const rows = await prisma.aiProviderConnection.findMany({
      where: { scope: 'SYSTEM' },
      orderBy: { provider: 'asc' },
      select: { id: true, provider: true, credentialRef: true, status: true, purposes: true },
    });
    expect(
      rows.map(({ id, provider, credentialRef, status }) => ({
        id,
        provider,
        credentialRef,
        status,
      })),
    ).toEqual([
      {
        id: 'aic_system_cline',
        provider: 'cline',
        credentialRef: 'CLINE_API_KEY',
        status: 'ACTIVE',
      },
      {
        id: 'aic_system_openrouter',
        provider: 'openrouter',
        credentialRef: 'OPENROUTER_API_KEY',
        status: 'ACTIVE',
      },
    ]);
    // Reading out is ElevenLabs' alone (ADR-143).
    for (const row of rows) expect(row.purposes).toEqual(purposesOf(row.provider));
  });
});

describe('the check constraints', () => {
  it('keeps speech to ElevenLabs and ElevenLabs to speech', async () => {
    for (const [provider, purpose] of [
      ['openrouter', 'speech'],
      ['elevenlabs', 'chat'],
    ] as const) {
      await expect(
        prisma.aiProviderConnection.create({
          data: {
            scope: 'USER',
            ownerUserId: userId,
            provider,
            label: 'Falsch',
            purposes: [purpose],
            ...secretColumns,
          },
        }),
      ).rejects.toThrow();
    }
  });

  const refused: [string, Record<string, unknown>][] = [
    ['a personal connection without its person', { scope: 'USER', ...secretColumns }],
    [
      'a personal connection that also names a workspace',
      { scope: 'USER', ownerUserId: '$user', workspaceId: '$workspace', ...secretColumns },
    ],
    [
      'a workspace connection that also names a person',
      { scope: 'WORKSPACE', ownerUserId: '$user', workspaceId: '$workspace', ...secretColumns },
    ],
    [
      'a deployment connection that names a workspace',
      { scope: 'SYSTEM', workspaceId: '$workspace', credentialRef: 'OPENROUTER_API_KEY' },
    ],
    ['a connection with neither a secret nor a reference', { scope: 'USER', ownerUserId: '$user' }],
    [
      'a connection with both a secret and a reference',
      {
        scope: 'USER',
        ownerUserId: '$user',
        credentialRef: 'OPENROUTER_API_KEY',
        ...secretColumns,
      },
    ],
    [
      'half a secret',
      { scope: 'USER', ownerUserId: '$user', ...secretColumns, secretAuthTag: null },
    ],
    [
      "a person's connection that names the deployment's environment variable",
      { scope: 'USER', ownerUserId: '$user', credentialRef: 'OPENROUTER_API_KEY' },
    ],
    [
      'a workspace connection that names an environment variable',
      { scope: 'WORKSPACE', workspaceId: '$workspace', credentialRef: 'OPENROUTER_API_KEY' },
    ],
    [
      "a deployment connection that names another provider's variable",
      { scope: 'SYSTEM', provider: 'cline', credentialRef: 'OPENROUTER_API_KEY' },
    ],
    [
      'a deployment connection that names an unrelated secret',
      { scope: 'SYSTEM', credentialRef: 'S3_SECRET_ACCESS_KEY' },
    ],
    [
      'an unknown provider',
      { scope: 'USER', ownerUserId: '$user', provider: 'elsewhere', ...secretColumns },
    ],
    [
      'an unknown purpose',
      { scope: 'USER', ownerUserId: '$user', purposes: ['chat', 'mining'], ...secretColumns },
    ],
    [
      'the legacy binding on a personal connection',
      { scope: 'USER', ownerUserId: '$user', ...secretColumns, secretBinding: 'LEGACY_PURPOSE' },
    ],
    ['an empty label', { scope: 'USER', ownerUserId: '$user', label: '', ...secretColumns }],
  ];

  it.each(refused)('refuses %s', async (_name, shape) => {
    const resolved = Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [
        key,
        value === '$user' ? userId : value === '$workspace' ? workspaceId : value,
      ]),
    );
    await expect(
      prisma.aiProviderConnection.create({
        data: { provider: 'openrouter', label: 'Test', purposes: ['chat'], ...resolved } as never,
      }),
    ).rejects.toThrow();
  });

  it('accepts every provider and every purpose the contracts name', async () => {
    // The constraint and the contracts list the same values; a purpose added
    // to one and not the other fails here rather than in a person's save.
    for (const provider of AI_CONNECTION_PROVIDERS) {
      const row = await prisma.aiProviderConnection.create({
        data: {
          scope: 'USER',
          ownerUserId: userId,
          provider,
          label: 'Alle',
          purposes: purposesOf(provider),
          ...secretColumns,
        },
      });
      await prisma.aiProviderConnection.delete({ where: { id: row.id } });
    }
  });

  it('allows several connections for one person', async () => {
    for (const label of ['Erste', 'Zweite']) {
      await prisma.aiProviderConnection.create({
        data: {
          scope: 'USER',
          ownerUserId: userId,
          provider: 'openrouter',
          label,
          purposes: ['chat'],
          ...secretColumns,
        },
      });
    }
    expect(await prisma.aiProviderConnection.count({ where: { ownerUserId: userId } })).toBe(2);
  });

  it('allows one connection per workspace and provider, and one per provider for the deployment', async () => {
    const workspaceRow = {
      scope: 'WORKSPACE' as const,
      workspaceId: otherWorkspaceId,
      provider: 'openrouter',
      label: 'OpenRouter',
      purposes: ['chat'],
      ...secretColumns,
    };
    await prisma.aiProviderConnection.create({ data: workspaceRow });
    await expect(prisma.aiProviderConnection.create({ data: workspaceRow })).rejects.toThrow();
    await expect(
      prisma.aiProviderConnection.create({
        data: {
          scope: 'SYSTEM',
          provider: 'openrouter',
          label: 'Second',
          credentialRef: 'OPENROUTER_API_KEY',
          purposes: ['chat'],
        },
      }),
    ).rejects.toThrow();
  });

  it("goes with its person: deleting the account deletes the person's connections", async () => {
    const person = await prisma.user.create({
      data: { email: `conn-gone-${suffix}@exocortex.test`, name: 'Gone', emailVerified: true },
    });
    await prisma.aiProviderConnection.create({
      data: {
        scope: 'USER',
        ownerUserId: person.id,
        provider: 'cline',
        label: 'Abo',
        purposes: ['chat'],
        ...secretColumns,
      },
    });
    await prisma.user.delete({ where: { id: person.id } });
    expect(await prisma.aiProviderConnection.count({ where: { ownerUserId: person.id } })).toBe(0);
  });
});

/**
 * The copy statement of the migration, replayed against a stand-in for the
 * table it read from. The live table is gone after the migration, so the
 * stand-in is a temporary table of the same shape on the same connection.
 */
function migrationCopyStatement(): string {
  const sql = readFileSync(
    join(__dirname, '../prisma/migrations/20261227010000_ai_provider_connections/migration.sql'),
    'utf8',
  );
  const start = sql.indexOf(
    'INSERT INTO "ai_provider_connection"\n  (\n    "id", "scope", "workspaceId"',
  );
  const end = sql.indexOf(`WHERE "purpose" = 'AI_OPENROUTER';`, start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end + `WHERE "purpose" = 'AI_OPENROUTER';`.length);
}

describe('the migration of the workspace keys', () => {
  it('carries a workspace key over unchanged, as a legacy-bound workspace connection', async () => {
    const copy = migrationCopyStatement();
    const legacyId = `legacy-${suffix}`;
    const lastUsedAt = new Date('2026-12-01T10:00:00.000Z');
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`
        CREATE TEMP TABLE "workspace_credential" (
          "id" TEXT, "workspaceId" TEXT, "purpose" TEXT, "ciphertext" TEXT, "iv" TEXT,
          "authTag" TEXT, "keyVersion" INTEGER, "hint" TEXT, "createdById" TEXT,
          "createdAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3), "lastUsedAt" TIMESTAMP(3)
        ) ON COMMIT DROP`);
      await tx.$executeRaw`
        INSERT INTO "workspace_credential" VALUES (
          ${legacyId}, ${workspaceId}, 'AI_OPENROUTER', 'Y2lwaGVy', 'aXY=', 'dGFn', 1, 'abcd',
          ${userId}, ${lastUsedAt}, ${lastUsedAt}, ${lastUsedAt}
        )`;
      await tx.$executeRawUnsafe(copy);
    });

    const row = await prisma.aiProviderConnection.findUniqueOrThrow({ where: { id: legacyId } });
    expect(row).toMatchObject({
      scope: 'WORKSPACE',
      workspaceId,
      ownerUserId: null,
      provider: 'openrouter',
      credentialRef: null,
      secretCiphertext: 'Y2lwaGVy',
      secretIv: 'aXY=',
      secretAuthTag: 'dGFn',
      secretKeyVersion: 1,
      secretBinding: 'LEGACY_PURPOSE',
      hint: 'abcd',
      status: 'ACTIVE',
      createdById: userId,
      lastUsedAt,
    });
    // What a workspace key paid for under ADR-090 when stage 1 migrated it;
    // stage 3's own migration adds `automation` (issue #406).
    expect(row.purposes).toEqual([
      'chat',
      'image',
      'title',
      'icon',
      'search_answer',
      'compaction',
      'fill',
    ]);
  });
});
