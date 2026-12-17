import { DELETED_ACCOUNT_USER_ID } from '@exocortex/contracts';
import { accountDeletionRegisterHash, Prisma, type PrismaClient } from '@exocortex/database';

/**
 * Deleting accounts again after a restore (issue #150 stage 3, ADR-132).
 *
 * A database restored from an older snapshot holds every account deleted
 * since that snapshot was taken. The register of deleted accounts
 * (`account_deletion_register`) is copied into every snapshot as a file of
 * its own, so the newest copy is always at hand even when the database is
 * old: one line per deleted account, the hash of its id and when it went.
 *
 *     <64 hex characters> TAB <ISO 8601 time>
 *
 * Re-applying writes the entries back into the restored register and runs the
 * ordinary `account-deletion` job for every account whose hash they name. The
 * job is the one from stage 2 (ADR-131): idempotent, objects before rows, and
 * it writes the register entry again at its end.
 */

export interface DeletionRegisterEntry {
  accountHash: string;
  deletedAt: Date;
}

const ENTRY = /^([0-9a-f]{64})\t(\S+)$/;

/**
 * Reads a register file. Blank lines and lines starting with `#` are skipped;
 * anything else that is not an entry is refused with its line number, because
 * a register that cannot be read whole would re-delete only some accounts and
 * say nothing about the rest. One hash named twice keeps its earliest time.
 */
export function parseDeletionRegister(text: string): DeletionRegisterEntry[] {
  const entries = new Map<string, Date>();
  const lines = text.split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.startsWith('#')) continue;
    const match = ENTRY.exec(line);
    const deletedAt = match === null ? null : new Date(match[2] as string);
    if (match === null || deletedAt === null || Number.isNaN(deletedAt.getTime())) {
      throw new Error(`Line ${String(index + 1)} of the deletion register is not an entry`);
    }
    const accountHash = match[1] as string;
    const known = entries.get(accountHash);
    if (known === undefined || deletedAt < known) entries.set(accountHash, deletedAt);
  }
  return [...entries].map(([accountHash, deletedAt]) => ({ accountHash, deletedAt }));
}

export interface ReapplyResult {
  /** Entries in the file. */
  entries: number;
  /** Entries the restored register did not have yet and got back. */
  registerRestored: number;
  /** Accounts in the restored database whose hash the register names. */
  matched: number;
  /** Of those, deleted again by the job. */
  deleted: number;
  /** Waiting for an admin: the account is the only OWNER of a shared workspace. */
  blocked: number;
  /** Failed; the ordinary sweep retries them (`run-account-deletions`). */
  failed: number;
}

/** Statuses of an open deletion; the partial unique index allows one per account. */
const OPEN = ['SCHEDULED', 'RUNNING', 'BLOCKED', 'FAILED'] as const;

/** How many account ids are hashed per query. */
const PAGE = 1_000;

/**
 * Finds the accounts of the restored database that the register names, by
 * hashing every id: the register holds no id to look up.
 */
export async function matchRegisteredAccounts(
  prisma: PrismaClient,
  entries: readonly DeletionRegisterEntry[],
): Promise<string[]> {
  const registered = new Set(entries.map((entry) => entry.accountHash));
  const matched: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.user.findMany({
      where: { id: { not: DELETED_ACCOUNT_USER_ID } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    for (const { id } of page) {
      if (registered.has(accountDeletionRegisterHash(id))) matched.push(id);
    }
    if (page.length < PAGE) break;
    cursor = page.at(-1)?.id;
  }
  return matched;
}

function numbersOf(value: Prisma.JsonValue | null): Record<string, number> {
  const counts: Record<string, number> = {};
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'number') counts[key] = entry;
    }
  }
  return counts;
}

/**
 * Makes the deletion of one registered account due now: the open deletion
 * the restored database already has, or a new one. Either is marked
 * `reappliedAfterRestore` in its counts, so the receipt says why it ran.
 */
async function scheduleNow(
  prisma: PrismaClient,
  userId: string,
  now: Date,
  correlationId: string,
): Promise<string> {
  const open = await prisma.accountDeletion.findFirst({
    where: { userId, status: { in: [...OPEN] } },
    select: { id: true, counts: true },
  });
  if (open !== null) {
    await prisma.accountDeletion.update({
      where: { id: open.id },
      data: {
        status: 'SCHEDULED',
        scheduledFor: now,
        leaseUntil: null,
        attempts: 0,
        errorCode: null,
        errorDetail: Prisma.DbNull,
        counts: { ...numbersOf(open.counts), reappliedAfterRestore: 1 },
      },
    });
    return open.id;
  }
  const created = await prisma.accountDeletion.create({
    data: {
      userId,
      // Nobody asked again: the register did. Admin is the origin whose
      // rules apply, and no requester is named.
      origin: 'ADMIN',
      requestedById: null,
      scheduledFor: now,
      correlationId,
      counts: { reappliedAfterRestore: 1 },
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Writes the register back and deletes every registered account the restored
 * database still has, one after the other, through `runDeletion` (the
 * account-deletion job). A second run finds nothing to match and changes
 * nothing.
 */
export async function reapplyAccountDeletions(input: {
  prisma: PrismaClient;
  entries: readonly DeletionRegisterEntry[];
  runDeletion: (deletionId: string) => Promise<void>;
  correlationId: string;
  now?: () => Date;
}): Promise<ReapplyResult> {
  const { prisma, entries } = input;
  const clock = input.now ?? (() => new Date());
  const restored = await prisma.accountDeletionRegister.createMany({
    data: entries.map((entry) => ({ accountHash: entry.accountHash, deletedAt: entry.deletedAt })),
    skipDuplicates: true,
  });

  const matched = await matchRegisteredAccounts(prisma, entries);
  const result: ReapplyResult = {
    entries: entries.length,
    registerRestored: restored.count,
    matched: matched.length,
    deleted: 0,
    blocked: 0,
    failed: 0,
  };
  for (const userId of matched) {
    const deletionId = await scheduleNow(prisma, userId, clock(), input.correlationId);
    await input.runDeletion(deletionId);
    const after = await prisma.accountDeletion.findUnique({
      where: { id: deletionId },
      select: { status: true },
    });
    if (after?.status === 'DONE') result.deleted += 1;
    else if (after?.status === 'BLOCKED') result.blocked += 1;
    else result.failed += 1;
  }
  return result;
}
