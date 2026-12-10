import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  type DocumentPathEntry,
  type DocumentType,
  OVERVIEW_UPCOMING_DAYS,
  OVERVIEW_UPCOMING_LIMIT,
  type OverviewAttention,
  type OverviewDocument,
  type OverviewUpcoming,
  type OverviewUpcomingEntry,
  type WorkspaceOverviewResponse,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { toIconColor } from '../documents/documents.service';
import { PRISMA } from '../platform/platform.module';

/** How many rows each list of the landing view is allowed to draw. */
const RECENT_LIMIT = 6;
const ATTENTION_LIMIT = 4;
const HOUR_IN_MS = 60 * 60 * 1000;
const DAY_IN_MS = 24 * HOUR_IN_MS;
const WEEK_IN_MS = 7 * DAY_IN_MS;
/**
 * How many date cells are read before the ones already over are dropped. A
 * span that started before today and runs on is the only kind the SQL cannot
 * rule out by its start, so the margin is for those.
 */
const UPCOMING_SCAN = 60;

interface DocumentRow {
  id: string;
  parentId: string | null;
  type: DocumentType;
  title: string;
  icon: string | null;
  iconColor: string | null;
  orderKey: string;
  updatedAt: Date;
  updatedBy: { name: string } | null;
  content: { yjsUpdatedAt: Date } | null;
}

/**
 * The later of the two timestamps a page has.
 *
 * `Document.updatedAt` only moves when the row itself changes: a rename, a
 * move, an icon. The body lives in Yjs and stamps `DocumentContent.yjsUpdatedAt`
 * instead. Ranking by the row alone would put a rename above an hour of
 * writing; ranking by Yjs alone would drop every page whose body was never
 * opened. The answer is the maximum of both.
 */
function editedAt(row: DocumentRow): Date {
  const yjs = row.content?.yjsUpdatedAt;
  if (yjs === undefined || yjs === null) return row.updatedAt;
  return yjs.getTime() > row.updatedAt.getTime() ? yjs : row.updatedAt;
}

/** Walks up the parent chain. Root first, the document itself excluded. */
function pathOf(row: DocumentRow, byId: Map<string, DocumentRow>): DocumentPathEntry[] {
  const path: DocumentPathEntry[] = [];
  let parentId = row.parentId;
  // A cycle cannot be written through the move endpoint, but a bounded loop
  // costs nothing and a landing view must never be the thing that hangs.
  while (parentId !== null && path.length < 12) {
    const parent = byId.get(parentId);
    if (parent === undefined) break;
    path.unshift({ id: parent.id, title: parent.title });
    parentId = parent.parentId;
  }
  return path;
}

/** Size of the branch under a page, all levels, the page itself excluded. */
function countDescendants(rootId: string, children: Map<string, string[]>): number {
  let total = 0;
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) continue;
    for (const child of children.get(current) ?? []) {
      total += 1;
      queue.push(child);
    }
  }
  return total;
}

function toOverviewDocument(row: DocumentRow, byId: Map<string, DocumentRow>): OverviewDocument {
  return {
    id: row.id,
    title: row.title,
    icon: row.icon,
    iconColor: toIconColor(row.iconColor),
    type: row.type,
    path: pathOf(row, byId),
  };
}

/**
 * Everything the landing view of a workspace shows, assembled in one place.
 *
 * Kept out of `WorkspacesService`: this is a read model over documents,
 * comments, references and attachments, and none of that is the workspace
 * aggregate's own business.
 */
@Injectable()
export class WorkspaceOverviewService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async get(workspaceId: string, userId: string): Promise<WorkspaceOverviewResponse> {
    await this.access.requireRole(workspaceId, userId);

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, name: true, _count: { select: { members: true } } },
    });
    if (workspace === null) throw AppError.notFound('Workspace');

    const rows = await this.loadDocuments(workspaceId);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const children = new Map<string, string[]>();
    for (const row of rows) {
      if (row.parentId === null) continue;
      const siblings = children.get(row.parentId);
      if (siblings === undefined) children.set(row.parentId, [row.id]);
      else siblings.push(row.id);
    }

    const [attachments, attention, upcoming, textExtraction] = await Promise.all([
      this.prisma.attachment.aggregate({
        where: { workspaceId, deletedAt: null },
        _count: { _all: true },
        _sum: { byteSize: true },
      }),
      this.loadAttention(workspaceId, byId),
      this.loadUpcoming(workspaceId, userId, byId, new Date()),
      this.loadTextExtraction(workspaceId),
    ]);

    const since = Date.now() - WEEK_IN_MS;
    const pages = rows.filter((row) => row.type === 'PAGE' && !this.isDatabaseRow(row, byId));
    const databases = rows.filter((row) => row.type === 'COLLECTION');

    return {
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      stats: {
        pageCount: pages.length,
        databaseCount: databases.length,
        editedThisWeek: rows.filter((row) => editedAt(row).getTime() >= since).length,
        memberCount: workspace._count.members,
        attachmentCount: attachments._count._all,
        attachmentBytes: attachments._sum.byteSize ?? 0,
      },
      recentlyEdited: rows
        .slice()
        .sort((a, b) => editedAt(b).getTime() - editedAt(a).getTime())
        .slice(0, RECENT_LIMIT)
        .map((row) => ({
          ...toOverviewDocument(row, byId),
          editedAt: editedAt(row).toISOString(),
          editedByName: row.updatedBy?.name ?? null,
        })),
      databases: databases
        .sort((a, b) => a.orderKey.localeCompare(b.orderKey))
        .map((row) => ({
          ...toOverviewDocument(row, byId),
          rowCount: children.get(row.id)?.length ?? 0,
        })),
      // Databases have their own block above. A top-level database listed in
      // both would be the same entry twice, once with the size of its table and
      // once with the size of its branch, which are the same number.
      sections: rows
        .filter((row) => row.parentId === null && row.type !== 'COLLECTION')
        .sort((a, b) => a.orderKey.localeCompare(b.orderKey))
        .map((row) => ({
          ...toOverviewDocument(row, byId),
          descendantCount: countDescendants(row.id, children),
        })),
      attention,
      upcoming,
      textExtraction,
    };
  }

  /**
   * "Demnächst fällig" (issue #353): the rows of every calendar view in the
   * workspace whose date has not ended yet and starts within the next
   * `OVERVIEW_UPCOMING_DAYS`, soonest first.
   *
   * A calendar view names its DATE column in `config.datePropertyId`, so the
   * set of columns is read from the views and a database with two calendars
   * on one column is asked once. The views' own filters are not applied:
   * this is a look across every calendar, and a filter that hides done tasks
   * in one view is that view's way of reading the rows, not a statement that
   * they are not due. Nothing is read while the reader switched it off.
   */
  private async loadUpcoming(
    workspaceId: string,
    userId: string,
    byId: Map<string, DocumentRow>,
    now: Date,
  ): Promise<OverviewUpcoming> {
    const reader = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { overviewUpcoming: true },
    });
    if (reader !== null && !reader.overviewUpcoming) return { enabled: false, entries: [] };

    const views = await this.prisma.databaseView.findMany({
      where: { type: 'CALENDAR', document: { workspaceId, archivedAt: null } },
      select: { documentId: true, config: true },
    });
    const propertyIds = new Set<string>();
    for (const view of views) {
      const config = view.config as { datePropertyId?: unknown } | null;
      if (typeof config?.datePropertyId === 'string') propertyIds.add(config.datePropertyId);
    }
    if (propertyIds.size === 0) return { enabled: true, entries: [] };

    const horizon = new Date(now.getTime() + OVERVIEW_UPCOMING_DAYS * DAY_IN_MS);
    const values = await this.prisma.documentPropertyValue.findMany({
      where: {
        propertyId: { in: [...propertyIds] },
        property: { type: 'DATE' },
        dateValue: { lt: horizon },
        // Started within the last day (an all-day date of today, a meeting
        // this morning), or a span still running. Which of those is over is
        // decided below, where the span's kind is known.
        OR: [
          { dateValue: { gte: new Date(now.getTime() - DAY_IN_MS) } },
          { dateEndValue: { gt: now } },
        ],
      },
      orderBy: { dateValue: 'asc' },
      take: UPCOMING_SCAN,
      select: {
        documentId: true,
        dateValue: true,
        dateEndValue: true,
        dateAllDay: true,
        property: { select: { documentId: true, name: true } },
      },
    });

    const entries: OverviewUpcomingEntry[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      if (entries.length >= OVERVIEW_UPCOMING_LIMIT) break;
      const start = value.dateValue;
      if (start === null) continue;
      const row = byId.get(value.documentId);
      // Only a live row of that very database: an archived row is absent from
      // `byId`, and a page that merely carries a stale value is not a row.
      if (row === undefined || row.parentId !== value.property.documentId) continue;
      const allDay = value.dateAllDay === true;
      const end = value.dateEndValue ?? (allDay ? new Date(start.getTime() + DAY_IN_MS) : start);
      if (end.getTime() <= now.getTime()) continue;
      // A row plotted by two calendars on two columns is listed once, at its
      // earlier date, which is the one the ascending order reaches first.
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      entries.push({
        ...toOverviewDocument(row, byId),
        startsAt: start.toISOString(),
        endsAt: value.dateEndValue === null ? null : value.dateEndValue.toISOString(),
        allDay,
        databaseId: value.property.documentId,
        propertyName: value.property.name,
      });
    }
    return { enabled: true, entries };
  }

  /** A row of a database is a `PAGE` whose parent is the `COLLECTION`. */
  private isDatabaseRow(row: DocumentRow, byId: Map<string, DocumentRow>): boolean {
    if (row.parentId === null) return false;
    return byId.get(row.parentId)?.type === 'COLLECTION';
  }

  private async loadDocuments(workspaceId: string): Promise<DocumentRow[]> {
    return this.prisma.document.findMany({
      where: { workspaceId, archivedAt: null },
      select: {
        id: true,
        parentId: true,
        type: true,
        title: true,
        icon: true,
        iconColor: true,
        orderKey: true,
        updatedAt: true,
        updatedBy: { select: { name: true } },
        content: { select: { yjsUpdatedAt: true } },
      },
    });
  }

  /**
   * The text recognition's progress over this workspace's files (issue #272).
   * Three counts over the attachment rows, so a restart of the queue changes
   * nothing about the answer.
   */
  private async loadTextExtraction(
    workspaceId: string,
  ): Promise<WorkspaceOverviewResponse['textExtraction']> {
    const pending = { workspaceId, deletedAt: null, textStatus: 'PENDING' } as const;
    const [queued, waiting, readLastHour] = await Promise.all([
      this.prisma.attachment.count({ where: { ...pending, textWaitingSince: null } }),
      this.prisma.attachment.count({ where: { ...pending, textWaitingSince: { not: null } } }),
      this.prisma.attachment.count({
        where: {
          workspaceId,
          deletedAt: null,
          textStatus: 'READY',
          textExtractedAt: { gte: new Date(Date.now() - HOUR_IN_MS) },
        },
      }),
    ]);
    return { queued, waiting, readLastHour };
  }

  /**
   * The four things that quietly pile up: unresolved threads, references
   * pointing at nothing, attachments whose text extraction never finished, and
   * pages that open by saying their own title again. Each answers with a count
   * and the first few pages to click on, because a count on its own only tells
   * the reader to go looking.
   */
  private async loadAttention(
    workspaceId: string,
    byId: Map<string, DocumentRow>,
  ): Promise<WorkspaceOverviewResponse['attention']> {
    const [comments, links, stalled, repeatedTitles] = await Promise.all([
      this.prisma.comment.groupBy({
        by: ['documentId'],
        where: { workspaceId, resolvedAt: null, parentId: null },
        _count: { _all: true },
      }),
      this.prisma.documentLink.groupBy({
        by: ['sourceDocumentId'],
        where: { workspaceId, targetDocumentId: null },
        _count: { _all: true },
      }),
      // A queued file is progress, not a loose end: during a bulk import
      // thousands of them are, and they are counted in `textExtraction`.
      this.prisma.attachment.groupBy({
        by: ['documentId'],
        where: {
          workspaceId,
          deletedAt: null,
          OR: [
            { textStatus: 'FAILED' },
            { textStatus: 'PENDING', textWaitingSince: { not: null } },
          ],
        },
        _count: { _all: true },
      }),
      /*
       * Pages whose first block is a first-level heading that starts with the
       * page's own title. Raw SQL because the condition compares two columns of
       * two tables, one of them inside a JSON document, which no Prisma filter
       * expresses -- and because it has to stay one indexed scan: this runs
       * every time somebody opens a workspace.
       *
       * `starts_with` rather than `LIKE`: a title containing `%` or `_` is
       * ordinary text, not a pattern, and nobody should have to escape it here.
       */
      this.prisma.$queryRaw<{ documentId: string }[]>`
        SELECT d.id AS "documentId"
        FROM document d
        JOIN document_content c ON c."documentId" = d.id
        WHERE d."workspaceId" = ${workspaceId}
          AND d."archivedAt" IS NULL
          AND d.type = 'PAGE'
          AND c."plainText" IS NOT NULL
          AND c."proseMirrorJson" -> 'content' -> 0 ->> 'type' = 'heading'
          AND c."proseMirrorJson" -> 'content' -> 0 -> 'attrs' ->> 'level' = '1'
          AND starts_with(lower(split_part(c."plainText", E'\n', 1)), lower(d.title))
      `,
    ]);

    const collect = (groups: { id: string | null; count: number }[]): OverviewAttention => {
      const visible = groups.filter((group) => group.id !== null && byId.has(group.id));
      return {
        count: visible.reduce((sum, group) => sum + group.count, 0),
        documents: visible.slice(0, ATTENTION_LIMIT).flatMap((group) => {
          const row = group.id === null ? undefined : byId.get(group.id);
          return row === undefined ? [] : [toOverviewDocument(row, byId)];
        }),
      };
    };

    return {
      openComments: collect(
        comments.map((group) => ({ id: group.documentId, count: group._count._all })),
      ),
      brokenLinks: collect(
        links.map((group) => ({ id: group.sourceDocumentId, count: group._count._all })),
      ),
      stalledAttachments: collect(
        stalled.map((group) => ({ id: group.documentId, count: group._count._all })),
      ),
      duplicateTitleHeadings: collect(
        repeatedTitles.map((row) => ({ id: row.documentId, count: 1 })),
      ),
    };
  }
}
