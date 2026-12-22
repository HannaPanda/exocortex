import { type Settings } from '@exocortex/contracts';
import { DELETED_ATTACHMENT_TEXT, type PrismaClient } from '@exocortex/database';
import { type RedisEventBus } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { DAY_MS, type MaintenanceTask } from './context';

/**
 * The deployment's retention periods (issue #150 stage 3, ADR-132).
 *
 * One nightly task, one function per kind of data, one `retention.*` setting
 * per function. Every setting defaults to 0, which skips its function: a
 * deployment that never sets one deletes exactly what it deleted before.
 * The weekly versions of a page are thinned by `prune-snapshots`, the agents'
 * memory notes by `prune-memories` and the text of AI runs by
 * `prune-ai-run-payloads`; their periods are described with these in
 * `docs/privacy-data-lifecycle.md`.
 *
 * Every function works in batches and is idempotent: it deletes what is older
 * than its cutoff, and a second run finds nothing older left. Stored objects
 * go before the rows that name them, so a storage that fails leaves the row
 * for the next run instead of an object nobody can find. The log holds counts.
 */

/** Rows deleted per statement. */
const BATCH = 500;
/** Statements per kind and run; the next night takes the rest. */
const MAX_BATCHES = 40;
/** Chats or trashed page trees per run: each one is several statements and objects. */
const MAX_TREES = 50;

export type RetentionCounts = Record<string, number>;

export interface RetentionInput {
  prisma: PrismaClient;
  storage: ObjectStorage;
  bus: RedisEventBus;
  /** Everything older than this goes. */
  cutoff: Date;
  correlationId: string;
}

/**
 * Deletes rows in batches: `select` names up to `BATCH` ids that are due,
 * `remove` deletes them. Stops when a batch comes back short, or after
 * `MAX_BATCHES`, so one night never holds the database for long.
 */
async function inBatches(
  select: (take: number) => Promise<string[]>,
  remove: (ids: string[]) => Promise<number>,
): Promise<number> {
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const ids = await select(BATCH);
    if (ids.length === 0) break;
    removed += await remove(ids);
    if (ids.length < BATCH) break;
  }
  return removed;
}

const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

/**
 * Expired sessions and expired verification values (password reset, e-mail
 * check), counted from their expiry. Neither can be used any more; the OAuth
 * rows that named a session keep their own rows (`SetNull`).
 */
export async function pruneExpiredSessions({
  prisma,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  const sessions = await inBatches(
    async (take) =>
      ids(
        await prisma.session.findMany({
          where: { expiresAt: { lt: cutoff } },
          select: { id: true },
          take,
        }),
      ),
    async (batch) => (await prisma.session.deleteMany({ where: { id: { in: batch } } })).count,
  );
  const verifications = await inBatches(
    async (take) =>
      ids(
        await prisma.verification.findMany({
          where: { expiresAt: { lt: cutoff } },
          select: { id: true },
          take,
        }),
      ),
    async (batch) => (await prisma.verification.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { sessions, verifications };
}

/**
 * Credentials that stopped working, counted from their revocation or expiry:
 * API tokens (their tickets and ended large uploads go with them by cascade),
 * OAuth access and refresh tokens, and page shares and public links.
 */
export async function pruneDeadCredentials({
  prisma,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  const deadSince = { OR: [{ revokedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] };
  const oauthDeadSince = { OR: [{ revoked: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] };
  const apiTokens = await inBatches(
    async (take) =>
      ids(await prisma.apiToken.findMany({ where: deadSince, select: { id: true }, take })),
    async (batch) => (await prisma.apiToken.deleteMany({ where: { id: { in: batch } } })).count,
  );
  const oauthAccessTokens = await inBatches(
    async (take) =>
      ids(
        await prisma.oauthAccessToken.findMany({
          where: oauthDeadSince,
          select: { id: true },
          take,
        }),
      ),
    async (batch) =>
      (await prisma.oauthAccessToken.deleteMany({ where: { id: { in: batch } } })).count,
  );
  const oauthRefreshTokens = await inBatches(
    async (take) =>
      ids(
        await prisma.oauthRefreshToken.findMany({
          where: oauthDeadSince,
          select: { id: true },
          take,
        }),
      ),
    async (batch) =>
      (await prisma.oauthRefreshToken.deleteMany({ where: { id: { in: batch } } })).count,
  );
  const shares = await inBatches(
    async (take) =>
      ids(await prisma.documentShare.findMany({ where: deadSince, select: { id: true }, take })),
    async (batch) =>
      (await prisma.documentShare.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { apiTokens, oauthAccessTokens, oauthRefreshTokens, shares };
}

/** Audit log entries older than the period. */
export async function pruneAuditLog({ prisma, cutoff }: RetentionInput): Promise<RetentionCounts> {
  const auditEntries = await inBatches(
    async (take) =>
      ids(
        await prisma.auditLog.findMany({
          where: { createdAt: { lt: cutoff } },
          select: { id: true },
          take,
        }),
      ),
    async (batch) => (await prisma.auditLog.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { auditEntries };
}

/**
 * Receipts of account deletions that ended, finished or cancelled before the
 * cutoff. An open deletion is never touched, and the register a restore
 * re-applies deletions from is a table of its own that this never reads.
 */
export async function pruneDeletionReceipts({
  prisma,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  const ended = {
    OR: [
      { status: 'DONE' as const, finishedAt: { lt: cutoff } },
      { status: 'CANCELLED' as const, cancelledAt: { lt: cutoff } },
    ],
  };
  const deletionReceipts = await inBatches(
    async (take) =>
      ids(await prisma.accountDeletion.findMany({ where: ended, select: { id: true }, take })),
    async (batch) =>
      (await prisma.accountDeletion.deleteMany({ where: { id: { in: batch }, ...ended } })).count,
  );
  return { deletionReceipts };
}

/** Outbox rows processed before the cutoff; a row still waiting is never touched. */
export async function pruneOutbox({ prisma, cutoff }: RetentionInput): Promise<RetentionCounts> {
  const outboxEvents = await inBatches(
    async (take) =>
      ids(
        await prisma.outboxEvent.findMany({
          where: { processedAt: { lt: cutoff } },
          select: { id: true },
          take,
        }),
      ),
    async (batch) => (await prisma.outboxEvent.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { outboxEvents };
}

/**
 * The timeline of finished AI runs. The run row stays with its usage
 * figures, so the cost ledger keeps every run; the inspector of an old run
 * then shows no timeline.
 */
export async function pruneAiRunEvents({
  prisma,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  const due = {
    at: { lt: cutoff },
    run: { status: { notIn: ['PENDING' as const, 'RUNNING' as const] } },
  };
  const aiRunEvents = await inBatches(
    async (take) =>
      ids(await prisma.aiRunEvent.findMany({ where: due, select: { id: true }, take })),
    async (batch) => (await prisma.aiRunEvent.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { aiRunEvents };
}

/** Deletes stored objects; answers false when one could not be deleted. */
async function deleteObjects(storage: ObjectStorage, keys: readonly string[]): Promise<boolean> {
  try {
    for (const key of keys) await storage.deleteObject({ key });
    return true;
  } catch {
    return false;
  }
}

function keysOf(rows: readonly { storageKey: string; previewKey: string | null }[]): string[] {
  return rows.flatMap((row) =>
    [row.storageKey, row.previewKey].filter((key): key is string => key !== null),
  );
}

/**
 * Chats whose last message is older than the period, deleted the way their
 * owner deletes one for good (`ConversationArchiveService.deletePermanently`):
 * the files' objects first, then the messages and the chat, whose files go by
 * cascade; its runs stay as usage rows, detached and without their text. A
 * chat with a run still going is left for the next night.
 */
export async function pruneInactiveChats({
  prisma,
  storage,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  const chats = await prisma.aiConversation.findMany({
    where: {
      lastMessageAt: { lt: cutoff },
      runs: { none: { status: { in: ['PENDING', 'RUNNING'] } } },
    },
    select: { id: true },
    orderBy: { lastMessageAt: 'asc' },
    take: MAX_TREES,
  });
  let deleted = 0;
  let files = 0;
  let skipped = 0;
  for (const chat of chats) {
    const attachments = await prisma.attachment.findMany({
      where: { conversationId: chat.id },
      select: { storageKey: true, previewKey: true },
    });
    if (!(await deleteObjects(storage, keysOf(attachments)))) {
      skipped += 1;
      continue;
    }
    await prisma.$transaction([
      prisma.aiConversationMessage.deleteMany({ where: { conversationId: chat.id } }),
      prisma.aiRun.updateMany({
        where: { conversationId: chat.id },
        data: {
          conversationId: null,
          messages: [],
          resultText: null,
          payloadsPrunedAt: new Date(),
        },
      }),
      prisma.aiConversation.deleteMany({ where: { id: chat.id } }),
    ]);
    deleted += 1;
    files += attachments.length;
  }
  return { chats: deleted, chatFiles: files, chatsSkipped: skipped };
}

/**
 * Pages in the trash for longer than the period, deleted for good with their
 * sub-pages and files, as "Endgültig löschen" does
 * (`DocumentTrashService.deletePermanently`): the same audit entry, outbox
 * event and realtime event, with no actor. Memory workspaces keep their own
 * clock (`prune-memories`). A tree is taken whole or not at all: when any page
 * under a trashed one is not itself in the trash for that long, the tree waits.
 */
export async function pruneTrash({
  prisma,
  storage,
  bus,
  cutoff,
  correlationId,
}: RetentionInput): Promise<RetentionCounts> {
  const due = await prisma.document.findMany({
    where: { archivedAt: { lt: cutoff }, workspace: { isMemory: false } },
    select: { id: true, parentId: true, workspaceId: true, title: true },
    orderBy: { archivedAt: 'asc' },
    take: BATCH,
  });
  const dueIds = new Set(due.map((row) => row.id));
  // A root is a due page whose parent is not due itself: the top of a tree.
  const roots = due
    .filter((row) => row.parentId === null || !dueIds.has(row.parentId))
    .slice(0, MAX_TREES);

  const pagesByWorkspace = new Map<string, TreeRow[]>();
  let trees = 0;
  let pages = 0;
  let files = 0;
  let skipped = 0;
  for (const root of roots) {
    let all = pagesByWorkspace.get(root.workspaceId);
    if (all === undefined) {
      all = await prisma.document.findMany({
        where: { workspaceId: root.workspaceId },
        select: { id: true, parentId: true, archivedAt: true },
      });
      pagesByWorkspace.set(root.workspaceId, all);
    }
    const archivedAt = new Map(all.map((row) => [row.id, row.archivedAt]));
    const tree = subtree(all, root.id);
    const ripe = tree.every((id) => {
      const since = archivedAt.get(id) ?? null;
      return since !== null && since < cutoff;
    });
    if (!ripe) {
      skipped += 1;
      continue;
    }
    const attachments = await prisma.attachment.findMany({
      where: { documentId: { in: tree } },
      select: { id: true, storageKey: true, previewKey: true },
    });
    if (!(await deleteObjects(storage, keysOf(attachments)))) {
      skipped += 1;
      continue;
    }
    await prisma.$transaction(async (tx) => {
      await tx.attachment.deleteMany({ where: { id: { in: attachments.map((row) => row.id) } } });
      await tx.document.deleteMany({ where: { id: { in: tree } } });
      await tx.auditLog.create({
        data: {
          workspaceId: root.workspaceId,
          actorId: null,
          action: 'document.deleted',
          targetType: 'document',
          targetId: root.id,
          correlationId,
          metadata: {
            title: root.title,
            deletedCount: tree.length,
            attachmentCount: attachments.length,
            reason: 'retention',
          },
        },
      });
      await tx.outboxEvent.create({
        data: {
          workspaceId: root.workspaceId,
          type: 'document.deleted',
          payload: { documentId: root.id, documentIds: tree },
          correlationId,
        },
      });
    });
    await bus.publish({
      type: 'document.deleted',
      workspaceId: root.workspaceId,
      correlationId,
      emittedAt: new Date().toISOString(),
      payload: { documentId: root.id, documentIds: tree },
    });
    trees += 1;
    pages += tree.length;
    files += attachments.length;
  }
  return { trashTrees: trees, trashPages: pages, trashFiles: files, trashSkipped: skipped };
}

interface TreeRow {
  id: string;
  parentId: string | null;
  archivedAt: Date | null;
}

/** A page and every page under it. */
function subtree(
  rows: readonly { id: string; parentId: string | null }[],
  rootId: string,
): string[] {
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    children.set(row.parentId, [...(children.get(row.parentId) ?? []), row.id]);
  }
  const result = [rootId];
  const stack = [...(children.get(rootId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    result.push(current);
    stack.push(...(children.get(current) ?? []));
  }
  return result;
}

/**
 * Files deleted before the cutoff: out of the trash (issue #413) or, when
 * they never were in it, the rows left of them. Each is claimed first, by
 * taking `restorable` off, so nobody restores a file whose objects are about to
 * go; then the objects, and only when they are gone the row.
 */
export async function pruneDeletedFiles({
  prisma,
  storage,
  cutoff,
}: RetentionInput): Promise<RetentionCounts> {
  let skipped = 0;
  const deletedFiles = await inBatches(
    async (take) => {
      const due = await prisma.attachment.findMany({
        where: { deletedAt: { lt: cutoff } },
        select: { id: true },
        take,
      });
      // `deletedAt` again: a file restored since the read above is none of ours.
      const claimed = { id: { in: due.map((row) => row.id) }, deletedAt: { lt: cutoff } };
      await prisma.attachment.updateMany({
        where: claimed,
        data: { restorable: false, ...DELETED_ATTACHMENT_TEXT },
      });
      const rows = await prisma.attachment.findMany({
        where: { ...claimed, restorable: false },
        select: { id: true, storageKey: true, previewKey: true },
      });
      const gone: string[] = [];
      for (const row of rows) {
        if (await deleteObjects(storage, keysOf([row]))) gone.push(row.id);
        else skipped += 1;
      }
      // A batch whose objects all failed would be read again at once; ending
      // the loop leaves them for the next night.
      return gone.length === 0 && rows.length > 0 ? [] : gone;
    },
    async (batch) => (await prisma.attachment.deleteMany({ where: { id: { in: batch } } })).count,
  );
  return { deletedFiles, deletedFilesSkipped: skipped };
}

/**
 * A file deleted for good keeps no text (issue #150 stage 2); one in the
 * trash keeps it until it leaves (issue #413). The routes and the job
 * already empty it when a file is deleted; this is the net under them, and
 * it runs whatever the retention says because it is that rule, not a period.
 */
async function clearDeletedFileText(prisma: PrismaClient): Promise<number> {
  const cleared = await prisma.attachment.updateMany({
    where: {
      deletedAt: { not: null },
      restorable: false,
      OR: [
        { extractedText: { not: null } },
        { correctedText: { not: null } },
        { imageDescription: { not: null } },
      ],
    },
    data: DELETED_ATTACHMENT_TEXT,
  });
  return cleared.count;
}

type RetentionKey = Exclude<
  Extract<keyof Settings, `retention.${string}`>,
  'retention.weeklySnapshotDays'
>;

/** The function each setting drives, in the order they run. */
const KINDS: readonly {
  key: RetentionKey;
  run: (input: RetentionInput) => Promise<RetentionCounts>;
}[] = [
  { key: 'retention.expiredSessionDays', run: pruneExpiredSessions },
  { key: 'retention.revokedAccessDays', run: pruneDeadCredentials },
  { key: 'retention.outboxDays', run: pruneOutbox },
  { key: 'retention.aiRunEventDays', run: pruneAiRunEvents },
  { key: 'retention.inactiveChatDays', run: pruneInactiveChats },
  { key: 'retention.trashDays', run: pruneTrash },
  { key: 'retention.deletedFileDays', run: pruneDeletedFiles },
  { key: 'retention.deletionReceiptDays', run: pruneDeletionReceipts },
  // Last, so the audit entries the trash sweep writes tonight are not judged
  // by a period before they exist.
  { key: 'retention.auditLogDays', run: pruneAuditLog },
];

/**
 * Runs every retention kind whose setting is above 0 and logs one line of
 * counts, also when everything is off: the line is how an operator sees that
 * the default deleted nothing.
 */
export const applyRetention: MaintenanceTask = async (context) => {
  const { prisma, storage, bus, payload, logger, reportProgress } = context;
  const settings = await context.settings();
  const now = Date.now();
  await reportProgress(5, 'applyingRetention');

  const counts: RetentionCounts = { deletedFileTextsCleared: await clearDeletedFileText(prisma) };
  const periods: Record<string, number> = {};
  for (const [index, kind] of KINDS.entries()) {
    const retentionDays = settings[kind.key];
    periods[kind.key] = retentionDays;
    if (retentionDays === 0) continue;
    const result = await kind.run({
      prisma,
      storage,
      bus,
      cutoff: new Date(now - retentionDays * DAY_MS),
      correlationId: payload.correlationId,
    });
    Object.assign(counts, result);
    await reportProgress(5 + Math.round(((index + 1) / KINDS.length) * 95), 'applyingRetention');
  }
  await reportProgress(100, 'done');
  const deleted = Object.entries(counts)
    .filter(([key]) => !key.endsWith('Skipped') && key !== 'deletedFileTextsCleared')
    .reduce((sum, [, value]) => sum + value, 0);
  logger.info('Retention applied', { deleted, ...counts, periods });
};
