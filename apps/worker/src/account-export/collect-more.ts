import {
  agentProfiles,
  attentionItems,
  automations,
  changesets,
  evalCases,
  evalReviews,
  evalRuns,
  notionImports,
  renderTemplates,
  workflowRuns,
  workflows,
  workItems,
} from './collect-work';
import {
  batchArgs,
  chunks,
  EXPORT_BATCH_SIZE,
  type FurtherSectionsInput,
  JsonArrayWriter,
  writeAll,
} from './json-section';
import {
  agentMessageRecord,
  agentSessionRecord,
  auditEntryRecord,
  type CellRow,
  databaseRecord,
  databaseRowRecord,
  dateReminderRecord,
  favoriteRecord,
  invitationRecord,
  memberMessageRecord,
  memoryCheckpointRecord,
  overviewPinRecord,
  savedQueryRecord,
  templateRecord,
} from './personal-records';
/**
 * The categories a personal data export gained in stage 4 of issue #150
 * (ADR-128 addendum 2026-12-17): one JSON file each, read in batches and
 * serialised as they are read, so a person with a long history costs the
 * worker one batch of rows at a time and the archive's limit is met before a
 * category has been read to its end (`json-section.ts`).
 *
 * Every query is anchored on the person, as in `collect.ts`: rows they
 * created, wrote, were addressed by or answered. What the records keep and
 * leave out is decided in `personal-records.ts` and `work-records.ts`.
 */
export interface ExportSectionFile {
  /** The file name inside the archive. */
  name: string;
  /** How many records it holds. */
  count: number;
  content: Buffer;
}

type Section = (input: FurtherSectionsInput, out: JsonArrayWriter) => Promise<void>;

/** In the order they are written into the archive and named in its manifest. */
const SECTIONS: readonly (readonly [string, Section])[] = [
  ['favorites', favorites],
  ['start-page-pins', startPagePins],
  ['saved-queries', savedQueries],
  ['templates', templates],
  ['databases', databases],
  ['database-rows', databaseRows],
  ['date-reminders', dateReminders],
  ['work-items', workItems],
  ['attention-items', attentionItems],
  ['changesets', changesets],
  ['automations', automations],
  ['workflows', workflows],
  ['workflow-runs', workflowRuns],
  ['agent-profiles', agentProfiles],
  ['eval-cases', evalCases],
  ['eval-runs', evalRuns],
  ['eval-reviews', evalReviews],
  ['render-templates', renderTemplates],
  ['notion-imports', notionImports],
  ['agent-messages', agentMessages],
  ['member-messages', memberMessages],
  ['memory-checkpoints', memoryCheckpoints],
  ['agent-sessions', agentSessions],
  ['invitations', invitations],
  ['audit-log', auditLog],
];

/** The names of the files `collectFurtherSections` writes, without `.json`. */
export const FURTHER_SECTION_NAMES: readonly string[] = SECTIONS.map(([name]) => name);

export { type FurtherSectionsInput } from './json-section';

export async function collectFurtherSections(
  input: FurtherSectionsInput,
): Promise<ExportSectionFile[]> {
  const files: ExportSectionFile[] = [];
  for (const [name, read] of SECTIONS) {
    const out = new JsonArrayWriter(input.budget);
    await read(input, out);
    files.push({ name: `${name}.json`, count: out.count, content: out.toBuffer() });
  }
  return files;
}

// ---------------------------------------------------------------------------
// The person's own arrangements
// ---------------------------------------------------------------------------

/** Few by nature, and their order is the point, so read whole and in order. */
async function favorites({ prisma, userId, access }: FurtherSectionsInput, out: JsonArrayWriter) {
  const rows = await prisma.documentFavorite.findMany({
    where: { userId },
    orderBy: [{ orderKey: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      documentId: true,
      createdAt: true,
      document: { select: { workspaceId: true, title: true } },
    },
  });
  rows.forEach((row, index) => out.push(favoriteRecord(row, index + 1, access)));
}

/** The boxes pinned to start pages (issue #432), per workspace in their order. */
async function startPagePins({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  const rows = await prisma.overviewPin.findMany({
    where: { userId },
    orderBy: [{ workspaceId: 'asc' }, { position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      workspaceId: true,
      kind: true,
      documentId: true,
      viewId: true,
      savedQueryId: true,
      blockId: true,
      size: true,
      hidden: true,
      anchor: true,
      position: true,
      createdAt: true,
    },
  });
  for (const row of rows) out.push(overviewPinRecord(row));
}

async function savedQueries({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.savedQuery.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          icon: true,
          iconColor: true,
          definition: true,
          display: true,
          inSidebar: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    savedQueryRecord,
  );
}

async function templates({ prisma, userId, access }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.documentTemplate.findMany({
        where: {
          document: { createdById: userId },
          ...(after === undefined ? {} : { documentId: { gt: after } }),
        },
        orderBy: { documentId: 'asc' },
        take: EXPORT_BATCH_SIZE,
        select: {
          documentId: true,
          description: true,
          titlePattern: true,
          targetParentId: true,
          useCount: true,
          lastUsedAt: true,
          createdAt: true,
          updatedAt: true,
          document: { select: { workspaceId: true, title: true } },
        },
      }),
    (row) => templateRecord(row, access),
    (row) => row.documentId,
  );
}

/** The structure of the databases among the exported pages, a hundred at a time. */
async function databases({ prisma, pages }: FurtherSectionsInput, out: JsonArrayWriter) {
  const ids = pages.filter((page) => page.type === 'COLLECTION').map((page) => page.documentId);
  for (const slice of chunks(ids, 100)) {
    const rows = await prisma.document.findMany({
      where: { id: { in: slice }, type: 'COLLECTION' },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        databaseProperties: {
          orderBy: [{ orderKey: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            name: true,
            type: true,
            description: true,
            config: true,
            options: {
              orderBy: [{ orderKey: 'asc' }, { id: 'asc' }],
              select: { id: true, label: true, color: true },
            },
          },
        },
        databaseViews: {
          orderBy: [{ orderKey: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            name: true,
            type: true,
            filters: true,
            sorts: true,
            groupByPropertyId: true,
            config: true,
          },
        },
      },
    });
    for (const row of rows) {
      out.push(
        databaseRecord({ ...row, properties: row.databaseProperties, views: row.databaseViews }),
      );
    }
  }
}

/** The cells of the exported pages that are database rows, by page. */
async function databaseRows({ prisma, pages }: FurtherSectionsInput, out: JsonArrayWriter) {
  const ids = pages.filter((page) => page.type === 'PAGE').map((page) => page.documentId);
  for (const slice of chunks(ids)) {
    const cells: CellRow[] = await prisma.documentPropertyValue.findMany({
      where: { documentId: { in: slice } },
      orderBy: [{ documentId: 'asc' }, { property: { orderKey: 'asc' } }],
      select: {
        documentId: true,
        textValue: true,
        numberValue: true,
        boolValue: true,
        dateValue: true,
        dateEndValue: true,
        dateAllDay: true,
        jsonValue: true,
        property: {
          select: {
            id: true,
            name: true,
            type: true,
            documentId: true,
            options: { select: { id: true, label: true } },
          },
        },
      },
    });
    const byRow = new Map<string, CellRow[]>();
    for (const cell of cells) {
      const list = byRow.get(cell.documentId) ?? [];
      list.push(cell);
      byRow.set(cell.documentId, list);
    }
    for (const [documentId, rowCells] of byRow) out.push(databaseRowRecord(documentId, rowCells));
  }
}

async function dateReminders(
  { prisma, userId, access }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.databaseDateReminder.findMany({
        where: { userId },
        ...batchArgs(after),
        select: {
          id: true,
          leadMinutes: true,
          allDayHour: true,
          createdAt: true,
          updatedAt: true,
          property: {
            select: {
              id: true,
              name: true,
              document: { select: { id: true, workspaceId: true, title: true } },
            },
          },
          _count: { select: { deliveries: true } },
        },
      }),
    (row) => dateReminderRecord(row, access),
  );
}

// ---------------------------------------------------------------------------
// Messages and receipts
// ---------------------------------------------------------------------------

async function agentMessages({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.agentMessage.findMany({
        where: { OR: [{ senderId: userId }, { recipientId: userId }] },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          senderId: true,
          recipientId: true,
          subject: true,
          body: true,
          client: true,
          projectKey: true,
          documentId: true,
          readAt: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
    (row) => agentMessageRecord(row, userId),
  );
}

async function memberMessages({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.memberMessage.findMany({
        where: { OR: [{ senderId: userId }, { recipientId: userId }] },
        ...batchArgs(after),
        select: { id: true, senderId: true, recipientId: true, sentAt: true },
      }),
    (row) => memberMessageRecord(row, userId),
  );
}

async function memoryCheckpoints({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.memoryCheckpoint.findMany({
        where: { userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          sessionId: true,
          client: true,
          projectKey: true,
          messageCount: true,
          evidenceChars: true,
          documentId: true,
          createdAt: true,
        },
      }),
    memoryCheckpointRecord,
  );
}

async function agentSessions({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.agentSession.findMany({
        where: { userId },
        ...batchArgs(after),
        select: { id: true, clientLabel: true, transport: true, startedAt: true, lastSeenAt: true },
      }),
    agentSessionRecord,
  );
}

/** Never the invitee's address or the token's hash: neither is selected. */
async function invitations({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.invitation.findMany({
        where: { OR: [{ invitedById: userId }, { acceptedById: userId }] },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          workspaceRole: true,
          role: true,
          invitedById: true,
          acceptedById: true,
          expiresAt: true,
          acceptedAt: true,
          revokedAt: true,
          declinedAt: true,
          createdAt: true,
        },
      }),
    (row) => invitationRecord(row, userId),
  );
}

/** Never the metadata: it is not selected. */
async function auditLog({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.auditLog.findMany({
        where: { actorId: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          action: true,
          targetType: true,
          targetId: true,
          createdAt: true,
        },
      }),
    auditEntryRecord,
  );
}
