import {
  ACCOUNT_DELETION_MAX_ATTEMPTS,
  ACCOUNT_DELETION_STEPS,
  type AccountDeletionStep,
  DELETED_ACCOUNT_EMAIL,
  DELETED_ACCOUNT_NAME,
  DELETED_ACCOUNT_USER_ID,
  type QUEUE_NAMES,
} from '@exocortex/contracts';
import {
  accountDeletionRegisterHash,
  classifyAccountWorkspaces,
  DELETED_ATTACHMENT_TEXT,
  lockAccountCredentials,
  Prisma,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type JobHandler } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

/**
 * Removes what an account left waiting in Redis: queued or failed jobs that
 * carry its id or its address, and the keys that name it. Injected, so the
 * tests run without Redis; `createQueuePurge` is the real one.
 */
export type QueuePurge = (input: { userId: string; email: string | null }) => Promise<number>;

export interface AccountDeletionDependencies {
  prisma: PrismaClient;
  storage: ObjectStorage;
  purgeQueues: QueuePurge;
  /**
   * Called after each finished step. The tests throw from it to stop a run
   * halfway, which is how resuming is proven; production passes nothing.
   */
  afterStep?: (step: AccountDeletionStep) => Promise<void>;
  now?: () => Date;
}

/** How long one worker holds a deletion before another may take it over. */
const LEASE_MS = 30 * 60 * 1000;
/** A failed attempt waits this long, times the attempts so far, before the next. */
const RETRY_BACKOFF_MS = 60 * 60 * 1000;

type Counts = Record<string, number>;

interface StepContext {
  prisma: PrismaClient;
  storage: ObjectStorage;
  purgeQueues: QueuePurge;
  userId: string;
  now: Date;
  logger: Logger;
}

/**
 * Deletes stored objects one by one. A key that is already gone succeeds; a
 * storage that cannot be reached throws, which fails the step before any row
 * that names the object is deleted, so the next attempt finds the keys again.
 */
async function deleteObjects(storage: ObjectStorage, keys: readonly string[]): Promise<number> {
  for (const key of keys) await storage.deleteObject({ key });
  return keys.length;
}

function keysOf(rows: readonly { storageKey: string; previewKey: string | null }[]): string[] {
  return rows.flatMap((row) =>
    [row.storageKey, row.previewKey].filter((key): key is string => key !== null),
  );
}

/** Ensures the account that authored content in shared workspaces points at. */
async function ensurePlaceholder(prisma: PrismaClient, now: Date): Promise<void> {
  await prisma.user.upsert({
    where: { id: DELETED_ACCOUNT_USER_ID },
    update: {},
    create: {
      id: DELETED_ACCOUNT_USER_ID,
      email: DELETED_ACCOUNT_EMAIL,
      name: DELETED_ACCOUNT_NAME,
      emailVerified: false,
      role: 'USER',
      // Disabled from its first moment and without a login method: the
      // session hook refuses it, and there is no password to try.
      disabledAt: now,
    },
  });
}

const STEPS: Record<AccountDeletionStep, (context: StepContext) => Promise<Counts>> = {
  /** Repeats the lock the request made, in case the account was re-enabled by hand since. */
  async lock({ prisma, userId, now }) {
    const result = await prisma.$transaction((tx) => lockAccountCredentials(tx, userId, now));
    return { accountFound: result.found ? 1 : 0 };
  },

  /**
   * Personal data exports: the archive first, then the row (stage 1 found
   * the row cascades with the account and the object does not).
   */
  async exports({ prisma, storage, userId }) {
    const rows = await prisma.accountExport.findMany({
      where: { userId },
      select: { id: true, storageKey: true },
    });
    const objects = await deleteObjects(
      storage,
      rows.flatMap((row) => (row.storageKey === null ? [] : [row.storageKey])),
    );
    const deleted = await prisma.accountExport.deleteMany({ where: { userId } });
    return { exportObjects: objects, exports: deleted.count };
  },

  /**
   * The person's own AI chats and the pictures in them, wherever they were
   * held: the bytes first, then the files' rows, then the chats. Runs are
   * emptied with the account at the end.
   */
  async conversations({ prisma, storage, userId }) {
    const files = await prisma.attachment.findMany({
      where: { conversation: { createdById: userId } },
      select: { id: true, storageKey: true, previewKey: true },
    });
    const objects = await deleteObjects(storage, keysOf(files));
    await prisma.attachment.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
    const chats = await prisma.aiConversation.deleteMany({ where: { createdById: userId } });
    return { chatFiles: files.length, chatObjects: objects, chats: chats.count };
  },

  /**
   * Every workspace whose only member is the person, with everything under
   * it. The objects of its files go first, soft-deleted ones included, then
   * the workspace row, from which pages, Yjs state, snapshots, comments,
   * search rows, embeddings, passages, chats, runs and memory cascade.
   */
  async sole_workspaces({ prisma, storage, userId }) {
    const { sole } = await classifyAccountWorkspaces(prisma, userId);
    let objects = 0;
    let pages = 0;
    for (const workspace of sole) {
      const files = await prisma.attachment.findMany({
        where: { workspaceId: workspace.id },
        select: { storageKey: true, previewKey: true },
      });
      objects += await deleteObjects(storage, keysOf(files));
      pages += await prisma.document.count({ where: { workspaceId: workspace.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
    return { workspacesDeleted: sole.length, workspaceObjects: objects, pages };
  },

  /** Jobs and keys in Redis that name the account (a failed capture holds a transcript). */
  async queues({ prisma, purgeQueues, userId }) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const removed = await purgeQueues({ userId, email: user?.email ?? null });
    return { queuedJobsRemoved: removed };
  },

  /**
   * What stays in shared workspaces gets the placeholder as its author:
   * pages, comments, files, saved searches and the shares the person granted.
   * Shares granted *to* the person go. A file deleted for good keeps no text;
   * one in the trash of a shared workspace is that workspace's content still.
   */
  async pseudonymise({ prisma, userId, now }) {
    await ensurePlaceholder(prisma, now);
    const to = DELETED_ACCOUNT_USER_ID;
    const sharesToPerson = await prisma.documentShare.deleteMany({ where: { granteeId: userId } });
    const counts = await prisma.$transaction(async (tx) => {
      const created = await tx.document.updateMany({
        where: { createdById: userId },
        data: { createdById: to },
      });
      const updated = await tx.document.updateMany({
        where: { updatedById: userId },
        data: { updatedById: to },
      });
      const comments = await tx.comment.updateMany({
        where: { createdById: userId },
        data: { createdById: to },
      });
      const deletedFiles = await tx.attachment.updateMany({
        where: { createdById: userId, deletedAt: { not: null }, restorable: false },
        data: DELETED_ATTACHMENT_TEXT,
      });
      const files = await tx.attachment.updateMany({
        where: { createdById: userId },
        data: { createdById: to },
      });
      const queriesCreated = await tx.savedQuery.updateMany({
        where: { createdById: userId },
        data: { createdById: to },
      });
      const queriesUpdated = await tx.savedQuery.updateMany({
        where: { updatedById: userId },
        data: { updatedById: to },
      });
      const shares = await tx.documentShare.updateMany({
        where: { createdById: userId },
        data: { createdById: to },
      });
      return {
        pagesReassigned: created.count,
        pagesLastEditedReassigned: updated.count,
        commentsReassigned: comments.count,
        filesReassigned: files.count,
        deletedFileTextsCleared: deletedFiles.count,
        savedQueriesReassigned: Math.max(queriesCreated.count, queriesUpdated.count),
        sharesReassigned: shares.count,
      };
    });
    return { ...counts, sharesToPersonDeleted: sharesToPerson.count };
  },

  /**
   * The person's address out of the records that outlive the account: the
   * invitation entries of the audit log, the invitation rows sent to that
   * address, and Better Auth's verification values for it.
   */
  async audit({ prisma, userId }): Promise<Counts> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (user === null) return { auditEntriesScrubbed: 0 };
    const email = user.email.toLowerCase();
    const scrubbed = await prisma.$executeRaw`
      UPDATE audit_log
      SET metadata = (metadata - 'email') || '{"emailRemoved": true}'::jsonb
      WHERE lower(metadata->>'email') = ${email}
    `;
    const invitations = await prisma.invitation.deleteMany({
      where: { OR: [{ email: { equals: email, mode: 'insensitive' } }, { acceptedById: userId }] },
    });
    const verifications = await prisma.verification.deleteMany({
      where: { OR: [{ identifier: { equals: email, mode: 'insensitive' } }, { value: userId }] },
    });
    return {
      auditEntriesScrubbed: scrubbed,
      invitationsDeleted: invitations.count,
      verificationsDeleted: verifications.count,
    };
  },

  /**
   * The account row. Everything still naming it cascades or is set null:
   * memberships, sessions, tokens, OAuth, preferences, devices, calendar
   * accounts, own AI connections, favourites, notification preferences,
   * agent and member messages, runs. Nothing authored is left to refuse it.
   *
   * In the same transaction the account's hash goes into the register that
   * survives a restore (issue #150 stage 3, ADR-132), so a database that has
   * the account gone also always has the entry that deletes it again.
   */
  async account({ prisma, userId, now }) {
    const accountHash = accountDeletionRegisterHash(userId);
    const [deleted] = await prisma.$transaction([
      prisma.user.deleteMany({ where: { id: userId } }),
      prisma.accountDeletionRegister.upsert({
        where: { accountHash },
        create: { accountHash, deletedAt: now },
        update: {},
      }),
    ]);
    return { accountDeleted: deleted.count };
  },
};

function mergeCounts(stored: Prisma.JsonValue | null, next: Counts): Counts {
  const merged: Counts = {};
  if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value === 'number') merged[key] = value;
    }
  }
  for (const [key, value] of Object.entries(next)) merged[key] = (merged[key] ?? 0) + value;
  return merged;
}

/**
 * Claims a due deletion for this worker. One `UPDATE` with the conditions in
 * its `WHERE`, so two workers (or two copies of the job) cannot both win: the
 * loser updates nothing and returns.
 */
async function claim(prisma: PrismaClient, deletionId: string, now: Date): Promise<boolean> {
  const claimed = await prisma.accountDeletion.updateMany({
    where: {
      id: deletionId,
      status: { in: ['SCHEDULED', 'RUNNING', 'FAILED'] },
      scheduledFor: { lte: now },
      attempts: { lt: ACCOUNT_DELETION_MAX_ATTEMPTS },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: {
      status: 'RUNNING',
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      attempts: { increment: 1 },
      errorCode: null,
      errorDetail: Prisma.DbNull,
    },
  });
  if (claimed.count === 0) return false;
  await prisma.accountDeletion.updateMany({
    where: { id: deletionId, startedAt: null },
    data: { startedAt: now },
  });
  return true;
}

/**
 * Carries out one account deletion (issue #150 stage 2, ADR-131).
 *
 * The row says which steps are done; each step is idempotent and is recorded
 * the moment it finishes, so a worker that stops halfway leaves a row the next
 * attempt resumes from, and a job that runs again after the end finds nothing
 * to claim. Before anything is deleted the sole-owner rule is asked again: a
 * workspace may have lost its other owner during the grace period, and the
 * deletion then waits as `BLOCKED` for an admin instead of orphaning it.
 */
export function createAccountDeletionProcessor(
  deps: AccountDeletionDependencies,
): JobHandler<typeof QUEUE_NAMES.accountDeletion> {
  const clock = deps.now ?? (() => new Date());
  return async ({ payload, logger }) => {
    const { deletionId } = payload;
    const { prisma } = deps;
    if (!(await claim(prisma, deletionId, clock()))) {
      logger.info('Account deletion not claimed', { deletionId });
      return;
    }
    const row = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    const done = new Set(row.completedSteps);
    let counts = mergeCounts(row.counts, {});

    // Asked before the first thing is deleted, and only while the workspaces
    // have not been sorted yet: once they are, there is nothing left to block.
    if (!done.has('sole_workspaces')) {
      const { blocking } = await classifyAccountWorkspaces(prisma, row.userId);
      if (blocking.length > 0) {
        const workspaces = blocking.map(({ id, name }) => ({ id, name }));
        await prisma.accountDeletion.update({
          where: { id: deletionId },
          data: {
            status: 'BLOCKED',
            leaseUntil: null,
            errorCode: 'account_deletion_sole_owner',
            errorDetail: { workspaces },
          },
        });
        logger.warn('Account deletion blocked by sole ownership', {
          deletionId,
          workspaceIds: workspaces.map((workspace) => workspace.id),
        });
        return;
      }
    }

    try {
      for (const step of ACCOUNT_DELETION_STEPS) {
        if (done.has(step)) continue;
        const stepCounts = await STEPS[step]({
          prisma,
          storage: deps.storage,
          purgeQueues: deps.purgeQueues,
          userId: row.userId,
          now: clock(),
          logger,
        });
        counts = mergeCounts(counts, stepCounts);
        done.add(step);
        await prisma.accountDeletion.update({
          where: { id: deletionId },
          data: {
            completedSteps: { push: step },
            counts,
            leaseUntil: new Date(clock().getTime() + LEASE_MS),
          },
        });
        if (deps.afterStep !== undefined) await deps.afterStep(step);
      }
    } catch (error) {
      const failedAt = clock();
      const attempts = row.attempts + 1;
      await prisma.accountDeletion.update({
        where: { id: deletionId },
        data: {
          status: 'FAILED',
          errorCode: 'failed',
          // The lease doubles as the earliest retry: the sweep skips the row
          // until it has passed, a little longer after every attempt.
          leaseUntil: new Date(failedAt.getTime() + RETRY_BACKOFF_MS * attempts),
        },
      });
      logger.error('Account deletion failed; it resumes at the next step', error, {
        deletionId,
        attempts,
        completedSteps: [...done],
      });
      return;
    }

    await prisma.accountDeletion.update({
      where: { id: deletionId },
      data: { status: 'DONE', finishedAt: clock(), leaseUntil: null, counts },
    });
    logger.info('Account deleted', { deletionId, counts });
  };
}
