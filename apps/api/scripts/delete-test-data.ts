/**
 * Sweeps up what an interrupted test run left behind.
 *
 * The third cleanup in this directory, and the one for the case the other two
 * cannot cover. `delete-workspaces.ts` and `delete-documents.ts` are told what
 * to remove by a run that finished. The integration suites clean up after
 * themselves too, in `afterAll` — but `afterAll` does not run when the process
 * is killed, and that is exactly when the mess is made: 21 workspaces had piled
 * up by 2026-08-12, in `Collab`/`Worker` pairs created in the same second,
 * because two packages test in parallel and an interrupt takes both.
 *
 * So this one is not told anything. It recognises test data by the only marker
 * that cannot be anything else: the accounts live at `@exocortex.test`, and
 * `.test` is reserved by RFC 6761 precisely so that it can never be a real
 * address. A workspace whose members are all such accounts was made by a test
 * run and by nothing else. A name prefix would have been the obvious rule and
 * the wrong one — it needs updating whenever a suite invents a name, and it
 * would happily match a real workspace somebody called "Docs".
 *
 * Two things it will not do. It never touches a workspace with even one real
 * member, and it never touches anything younger than `--older-than` (two hours
 * by default), so a suite running right now — in another terminal, or in the
 * turbo task that is about to start — cannot have the ground taken out from
 * under it.
 *
 * Usage:
 *   pnpm --filter @exocortex/api test-data:prune -- [--older-than 2] [--dry-run]
 *
 * `--dry-run` reads and prints, in every step, and writes nothing (#359). The
 * decisions live in `prune-test-data.ts`, where a unit test holds them to that.
 *
 * No longer part of `pnpm test`: the suites run against a throwaway stack of
 * their own, so this is an operator tool for leftovers on a real database.
 */
import { parseArgs } from 'node:util';

import { loadApiEnv } from '@exocortex/config';
import { createPrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { S3ObjectStorage } from '@exocortex/storage';

import {
  pruneTestData,
  TEST_EMAIL_SUFFIX,
  TEST_OAUTH_CLIENT_PREFIX,
  TEST_SIGNING_KEY_PREFIX,
  type TestDataStore,
} from './prune-test-data';

const DEFAULT_OLDER_THAN_HOURS = 2;

interface Options {
  olderThanHours: number;
  dryRun: boolean;
}

function parseOptions(): Options {
  const { values } = parseArgs({
    // pnpm forwards its own `--` separator; dropping it leaves `parseArgs`
    // looking at real flags only. Same trick as the scripts next door.
    args: process.argv.slice(2).filter((token) => token !== '--'),
    options: {
      'older-than': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const raw = values['older-than'];
  const olderThanHours = raw === undefined ? DEFAULT_OLDER_THAN_HOURS : Number(raw);
  if (!Number.isFinite(olderThanHours) || olderThanHours < 0) {
    throw new Error(`--older-than must be a number of hours, got ${String(raw)}`);
  }

  return { olderThanHours, dryRun: values['dry-run'] === true };
}

async function main(): Promise<void> {
  const options = parseOptions();
  const env = loadApiEnv();
  const logger = createLogger({ name: 'delete-test-data', level: 'warn', pretty: true });
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const storage = new S3ObjectStorage({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    logger,
  });

  const cutoff = new Date(Date.now() - options.olderThanHours * 60 * 60 * 1000);

  /**
   * Every deletion names the ids the plan listed *and* repeats the
   * recognition rule and the cutoff, so it can only ever remove a subset of
   * what a dry run would have shown.
   */
  const store: TestDataStore = {
    /**
     * The verification keys `mcp.service.integration.test.ts` publishes. Not
     * a workspace, but a signing key in a shared table is the one leftover
     * worth being thorough about: minted already expired, its private half
     * only ever existed in a test process, and still a key nobody can account
     * for should not outlive the run that made it.
     */
    findSigningKeys: async (before) =>
      (
        await prisma.jwks.findMany({
          where: { id: { startsWith: TEST_SIGNING_KEY_PREFIX }, createdAt: { lt: before } },
          select: { id: true },
        })
      ).map((row) => row.id),
    deleteSigningKeys: async (ids) =>
      (
        await prisma.jwks.deleteMany({
          where: {
            id: { in: ids, startsWith: TEST_SIGNING_KEY_PREFIX },
            createdAt: { lt: cutoff },
          },
        })
      ).count,

    /**
     * The OAuth clients `oauth-connector.spec.ts` registers. Registration is
     * open by design and the suite uses the real endpoint, so every run
     * leaves a client behind that the product deliberately cannot delete.
     * Recognised by the name the suite gives them.
     */
    findOauthClients: (before) =>
      prisma.oauthClient.findMany({
        where: { name: { startsWith: TEST_OAUTH_CLIENT_PREFIX }, createdAt: { lt: before } },
        select: { id: true, name: true },
      }),
    deleteOauthClients: async (ids) =>
      (
        await prisma.oauthClient.deleteMany({
          where: {
            id: { in: ids },
            name: { startsWith: TEST_OAUTH_CLIENT_PREFIX },
            createdAt: { lt: cutoff },
          },
        })
      ).count,

    findWorkspaceCandidates: async (before) =>
      (
        await prisma.workspace.findMany({
          where: {
            createdAt: { lt: before },
            members: { some: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } } },
          },
          select: {
            id: true,
            name: true,
            _count: { select: { documents: true } },
            members: { select: { user: { select: { email: true } } } },
          },
        })
      ).map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        documentCount: workspace._count.documents,
        memberEmails: workspace.members.map((member) => member.user.email),
      })),
    findAttachmentKeys: async (workspaceIds) =>
      (
        await prisma.attachment.findMany({
          where: { workspaceId: { in: workspaceIds } },
          select: { storageKey: true, previewKey: true },
        })
      ).flatMap((attachment) =>
        [attachment.storageKey, attachment.previewKey].filter((key): key is string => key !== null),
      ),
    countTestAccounts: (before) =>
      prisma.user.count({
        where: { email: { endsWith: TEST_EMAIL_SUFFIX }, createdAt: { lt: before } },
      }),

    deleteObject: (key) => storage.deleteObject({ key }),
    deleteWorkspaces: async (ids) =>
      (
        await prisma.workspace.deleteMany({
          where: {
            id: { in: ids },
            createdAt: { lt: cutoff },
            members: { every: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } } },
          },
        })
      ).count,
    deleteOrphanTestAccounts: async (before) =>
      (
        await prisma.user.deleteMany({
          where: {
            email: { endsWith: TEST_EMAIL_SUFFIX },
            createdAt: { lt: before },
            memberships: { none: {} },
            createdDocuments: { none: {} },
          },
        })
      ).count,
  };

  try {
    await pruneTestData(store, { cutoff, dryRun: options.dryRun });
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  // Housekeeping reports and exits clean rather than failing whatever called it.
  console.warn(
    'Could not prune test data:',
    error instanceof Error ? error.message : String(error),
  );
});
