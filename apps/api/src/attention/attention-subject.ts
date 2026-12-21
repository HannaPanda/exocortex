import {
  type AttentionItem,
  type AttentionSubject,
  type AttentionSubjectPage,
  attentionSubjectSchema,
  type RequestAttention,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient, type PrismaTransactionClient } from '@exocortex/database';

import { isApplicable } from '../changesets/changeset-mapper';
import { AppError } from '../common/app-error';

/**
 * What an approval is bound to (issue #140, ADR-068).
 *
 * A page's one revision is `DocumentContent.yjsUpdatedAt` (issue #120). An
 * approval records it for every page it names when it is asked; answering
 * compares again, and an answer given after a page moved approves nothing.
 * What is compared is the content alone: a rename or a move does not change
 * what an approval to write a page was about.
 */

interface PageState {
  workspaceId: string;
  title: string;
  revision: string | null;
}

async function pageStates(
  client: PrismaClient | PrismaTransactionClient,
  documentIds: readonly string[],
): Promise<Map<string, PageState>> {
  if (documentIds.length === 0) return new Map();
  const rows = await client.document.findMany({
    where: { id: { in: [...new Set(documentIds)] } },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      content: { select: { yjsUpdatedAt: true } },
    },
  });
  return new Map(
    rows.map((row) => [
      row.id,
      {
        workspaceId: row.workspaceId,
        title: row.title,
        revision: row.content?.yjsUpdatedAt.toISOString() ?? null,
      },
    ]),
  );
}

/**
 * The subject a request binds itself to, checked against the pages as they
 * are now. A page in another workspace is refused like a missing one; a
 * revision the asker sent that is no longer current is refused with the
 * current one, because asking for approval of a state that is already gone
 * would be asking about nothing.
 */
export async function subjectForRequest(
  prisma: PrismaClient,
  workspaceId: string,
  pages: NonNullable<RequestAttention['subjectPages']>,
): Promise<AttentionSubject> {
  const states = await pageStates(
    prisma,
    pages.map((page) => page.documentId),
  );
  const bound = pages.map((page) => {
    const state = states.get(page.documentId);
    if (state === undefined || state.workspaceId !== workspaceId || state.revision === null) {
      throw new AppError('attention_target_invalid', 'A subject page is not in this workspace', {
        documentId: page.documentId,
      });
    }
    if (page.revision !== undefined && page.revision !== state.revision) {
      throw new AppError('attention_subject_changed', 'A subject page changed since it was read', {
        documentId: page.documentId,
        currentYjsUpdatedAt: state.revision,
      });
    }
    return { documentId: page.documentId, revision: state.revision };
  });
  return { kind: 'pages', pages: bound };
}

/** Written only through the schema; a row that does not parse was edited by hand. */
export function parseSubject(value: Prisma.JsonValue | null): AttentionSubject | null {
  if (value === null) return null;
  const parsed = attentionSubjectSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The pages a subject names; none for a changeset, whose changes carry their own revisions. */
export function subjectPageIds(subject: AttentionSubject | null): string[] {
  return subject?.kind === 'pages' ? subject.pages.map((page) => page.documentId) : [];
}

/**
 * True when what the subject names has moved since: a page at another
 * revision or gone, a changeset whose changes no longer hash the same or
 * that is gone (issue #141).
 */
export async function subjectChanged(
  client: PrismaClient | PrismaTransactionClient,
  workspaceId: string,
  subject: AttentionSubject,
): Promise<boolean> {
  // A refused call is bound by its hash, which nothing rewrites, and by its
  // day, which `CallApprovalsService.staleReason` asks before this (issue #427).
  if (subject.kind === 'call') return false;
  if (subject.kind === 'changeset') {
    const changeset = await client.changeset.findUnique({
      where: { id: subject.changesetId },
      select: { workspaceId: true, contentHash: true },
    });
    return (
      changeset === null ||
      changeset.workspaceId !== workspaceId ||
      changeset.contentHash !== subject.hash
    );
  }
  const states = await pageStates(
    client,
    subject.pages.map((page) => page.documentId),
  );
  return subject.pages.some((page) => {
    const state = states.get(page.documentId);
    return (
      state === undefined || state.workspaceId !== workspaceId || state.revision !== page.revision
    );
  });
}

/**
 * The subject pages of several items as a reader sees them, in one query.
 * Keyed by attention item id; an item without a subject has no entry.
 */
export async function subjectPagesFor(
  prisma: PrismaClient,
  rows: readonly { id: string; workspaceId: string; subject: Prisma.JsonValue | null }[],
): Promise<Map<string, AttentionSubjectPage[]>> {
  const subjects = rows
    .map((row) => ({ row, subject: parseSubject(row.subject) }))
    .filter(
      (
        entry,
      ): entry is {
        row: (typeof rows)[number];
        subject: Extract<AttentionSubject, { kind: 'pages' }>;
      } => entry.subject?.kind === 'pages',
    );
  const states = await pageStates(
    prisma,
    subjects.flatMap((entry) => entry.subject.pages.map((page) => page.documentId)),
  );
  return new Map(
    subjects.map(({ row, subject }) => [
      row.id,
      subject.pages.map((page) => {
        const state = states.get(page.documentId);
        const visible = state !== undefined && state.workspaceId === row.workspaceId;
        return {
          documentId: page.documentId,
          revision: page.revision,
          title: visible ? state.title : null,
          changed: !visible || state.revision !== page.revision,
        };
      }),
    ]),
  );
}

/**
 * The changesets several items are about, as a reader sees them, in one
 * query (issue #141). Keyed by attention item id.
 */
export async function subjectChangesetsFor(
  prisma: PrismaClient,
  rows: readonly { id: string; workspaceId: string; subject: Prisma.JsonValue | null }[],
): Promise<Map<string, NonNullable<AttentionItem['changeset']>>> {
  const bound = rows
    .map((row) => ({ row, subject: parseSubject(row.subject) }))
    .filter(
      (
        entry,
      ): entry is {
        row: (typeof rows)[number];
        subject: Extract<AttentionSubject, { kind: 'changeset' }>;
      } => entry.subject?.kind === 'changeset',
    );
  if (bound.length === 0) return new Map();
  const changesets = await prisma.changeset.findMany({
    where: { id: { in: bound.map((entry) => entry.subject.changesetId) } },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      status: true,
      contentHash: true,
      closedAt: true,
      changes: {
        select: { status: true, kind: true, documentId: true, expectedRevision: true },
      },
    },
  });
  // Whether a pending change still fits is read against the pages as they
  // are now, by the rule the review page uses (issue #398).
  const pages = await pageStates(
    prisma,
    changesets.flatMap((changeset) =>
      changeset.changes
        .filter((change) => change.status === 'PENDING')
        .map((change) => change.documentId)
        .filter((id): id is string => id !== null),
    ),
  );
  const byId = new Map(changesets.map((changeset) => [changeset.id, changeset]));
  const result = new Map<string, NonNullable<AttentionItem['changeset']>>();
  for (const { row, subject } of bound) {
    const changeset = byId.get(subject.changesetId);
    if (changeset === undefined || changeset.workspaceId !== row.workspaceId) continue;
    const count = (status: string) =>
      changeset.changes.filter((change) => change.status === status).length;
    const outdated = changeset.changes.filter((change) => {
      if (change.status !== 'PENDING') return false;
      const page = change.documentId === null ? undefined : pages.get(change.documentId);
      const here = page?.workspaceId === changeset.workspaceId ? page : undefined;
      return !isApplicable(change, here);
    }).length;
    result.set(row.id, {
      id: changeset.id,
      title: changeset.title,
      status: changeset.status.toLowerCase(),
      pending: count('PENDING'),
      total: changeset.changes.length,
      applied: count('APPLIED'),
      rejected: count('REJECTED'),
      stale: count('STALE'),
      outdated,
      closed: changeset.closedAt !== null,
      intact: changeset.contentHash === subject.hash,
    });
  }
  return result;
}

/** Why an approval can no longer be given (issues #140 and #427). */
export type StaleReason = 'subject_changed' | 'expired' | 'conversation_deleted';

/**
 * Whether an approval of a call can still be given: within its day, and in a
 * chat, its chat still there. A work item's goes on without its run's
 * conversation, from its working state (issue #441, ADR-069).
 */
export function callApprovalStale(
  subject: AttentionSubject | null,
  run: { conversationId: string | null } | null,
  now: Date = new Date(),
  onWorkItem = false,
): Extract<StaleReason, 'expired' | 'conversation_deleted'> | null {
  if (subject?.kind !== 'call') return null;
  if (!onWorkItem && run?.conversationId == null) return 'conversation_deleted';
  return Date.parse(subject.expiresAt) <= now.getTime() ? 'expired' : null;
}

/**
 * Why answering an item now would approve nothing, or null (issue #140): a
 * page it is bound to moved, the person saw a state that no longer exists;
 * an approval of a refused call ran out of its day or lost its chat (issue
 * #427). The item is then settled as obsolete rather than refused, so the
 * asker hears about it and can ask again.
 *
 * An approval of a changeset is that changeset's decision (issue #398):
 * answering it without applying or rejecting would settle the question and
 * leave the proposal lying open, so that is refused. Deciding the last
 * change settles it.
 */
export async function staleSubject(
  prisma: PrismaClient,
  row: {
    workspaceId: string;
    subject: Prisma.JsonValue | null;
    aiRun: { conversationId: string | null } | null;
    workItem?: { id: string } | null;
  },
): Promise<StaleReason | null> {
  const subject = parseSubject(row.subject);
  if (subject === null) return null;
  const call = callApprovalStale(subject, row.aiRun, new Date(), (row.workItem ?? null) !== null);
  if (call !== null) return call;
  if (await subjectChanged(prisma, row.workspaceId, subject)) return 'subject_changed';
  if (subject.kind === 'changeset') {
    const changeset = await prisma.changeset.findUnique({
      where: { id: subject.changesetId },
      select: { closedAt: true },
    });
    if (changeset !== null && changeset.closedAt === null) {
      throw new AppError(
        'attention_changeset_undecided',
        'Decide the changeset (apply or reject); that settles this item',
        { changesetId: subject.changesetId },
      );
    }
  }
  return null;
}

/**
 * A refused call is decided where its values are shown (issue #427,
 * ADR-141): the browser's card, or a Telegram notice that carries them. The
 * app shows an item's title, not the call, so its signature decides none.
 * And only by its recipient (issue #441): the call runs in that person's
 * name, so on a work item nobody who manages the work stands in for them.
 */
export function assertCallDecidableVia(
  row: { subject: Prisma.JsonValue | null; recipientId: string | null },
  via: string,
  userId: string,
) {
  if (parseSubject(row.subject)?.kind !== 'call') return;
  if (via === 'app_signature') {
    throw new AppError(
      'app_decision_call_in_browser',
      'An approval of a refused call is decided in the browser, where its values are shown',
    );
  }
  if (row.recipientId !== userId) {
    throw AppError.forbidden('Only the person this was put to answers it');
  }
}
