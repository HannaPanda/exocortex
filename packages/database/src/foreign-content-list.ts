import { Prisma, type PrismaClient } from './client';
import { fileDigestColumns } from './foreign-marks';

/**
 * The stored foreign text one person may read, for the list "Als fremd
 * markiert" (issue #430): files that are not their own upload screened clean,
 * appointments of calendar mirrors, and values an AI fill wrote from foreign
 * material that are not their own trusted material.
 *
 * What the person may read is asked when the list is read, never stored: a
 * file on a page or a row of a workspace they are a member of now, or a file
 * on a chat of their own. A page only shared with them (ADR-044) is not
 * listed, and a run over it stays foreign for them.
 *
 * The SQL mirrors the trust predicates (`attachmentTrustFor` with no mark,
 * `aiFilledValueForeignText`) so the list holds exactly what is foreign by
 * nature; the service decides each entry's reason with the predicates
 * themselves. Entries are ordered newest first and paged by offset.
 */

export type ForeignContentListKind = 'file' | 'appointment' | 'ai_cell';

export interface ForeignContentListRow {
  kind: ForeignContentListKind;
  subjectId: string;
  /** The column of an AI value, `''` otherwise. */
  propertyId: string;
  workspaceId: string;
  workspaceName: string;
  label: string;
  columnName: string | null;
  placeKind: 'page' | 'conversation' | 'database';
  placeDocumentId: string | null;
  placeConversationId: string | null;
  placeDatabaseId: string | null;
  placeTitle: string | null;
  changedAt: Date;
  markId: string | null;
  markFingerprint: string | null;
  markedAt: Date | null;
  /** Files only. */
  createdById: string | null;
  correctedById: string | null;
  fetchedFromUrl: boolean | null;
  screening: string | null;
  storageKey: string | null;
  textDigest: string | null;
  descriptionDigest: string | null;
  /** The appointment's database mark, or the AI value's material origin (`null` for a cell that is gone). */
  origin: string | null;
  /** AI values only: the batch that wrote the value. */
  aiRunId: string | null;
}

export interface ForeignContentListInput {
  readerId: string;
  kind?: ForeignContentListKind | undefined;
  q?: string | undefined;
  workspaceId?: string | undefined;
  state: 'all' | 'marked' | 'unmarked';
  /** Exactly one entry, for a mark: the list's own predicate decides whether it may be marked. */
  subject?: { kind: ForeignContentListKind; subjectId: string; propertyId: string } | undefined;
  offset: number;
  limit: number;
}

/** `%`, `_` and `\` as literals for ILIKE. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

function fileBranch(readerId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT
      'file' AS "kind", a."id" AS "subjectId", '' AS "propertyId",
      a."workspaceId" AS "workspaceId",
      a."filename" AS "label", NULL::text AS "columnName",
      CASE WHEN a."conversationId" IS NULL THEN 'page' ELSE 'conversation' END AS "placeKind",
      a."documentId" AS "placeDocumentId", a."conversationId" AS "placeConversationId",
      NULL::text AS "placeDatabaseId",
      COALESCE(d."title", c."title") AS "placeTitle",
      GREATEST(a."createdAt", a."textExtractedAt", a."textCorrectedAt", a."imageDescribedAt")
        AS "changedAt",
      a."createdById" AS "createdById",
      CASE WHEN a."correctedText" IS NULL THEN NULL ELSE a."textCorrectedById" END
        AS "correctedById",
      a."fetchedFromUrl" AS "fetchedFromUrl", a."screening"::text AS "screening",
      a."storageKey" AS "storageKey", ${fileDigestColumns('a')},
      'attachment' AS "origin", NULL::text AS "aiRunId",
      'FILE' AS "markKind"
    FROM "attachment" a
    LEFT JOIN "document" d ON d."id" = a."documentId"
    LEFT JOIN "ai_conversation" c ON c."id" = a."conversationId"
    WHERE a."deletedAt" IS NULL
      AND a."generatedByRunId" IS NULL
      AND (COALESCE(a."correctedText", a."extractedText") IS NOT NULL
           OR a."imageDescription" IS NOT NULL)
      AND (
        (a."documentId" IS NOT NULL AND a."workspaceId" IN (SELECT "workspaceId" FROM ws))
        OR (a."conversationId" IS NOT NULL AND c."createdById" = ${readerId})
      )
      AND NOT (
        a."createdById" = ${readerId}
        AND (a."correctedText" IS NULL OR a."textCorrectedById" IS NULL
             OR a."textCorrectedById" = ${readerId})
        AND NOT a."fetchedFromUrl"
        AND a."screening" = 'CLEAN'
      )`;
}

function appointmentBranch(): Prisma.Sql {
  return Prisma.sql`
    SELECT
      'appointment' AS "kind", r."id" AS "subjectId", '' AS "propertyId",
      r."workspaceId" AS "workspaceId",
      r."title" AS "label", NULL::text AS "columnName",
      'database' AS "placeKind", r."id" AS "placeDocumentId", NULL::text AS "placeConversationId",
      col."id" AS "placeDatabaseId", col."title" AS "placeTitle",
      GREATEST(
        r."updatedAt",
        (SELECT max(v."updatedAt") FROM "document_property_value" v WHERE v."documentId" = r."id")
      ) AS "changedAt",
      NULL::text AS "createdById", NULL::text AS "correctedById",
      NULL::boolean AS "fetchedFromUrl", NULL::text AS "screening",
      NULL::text AS "storageKey", NULL::text AS "textDigest", NULL::text AS "descriptionDigest",
      col."foreignOrigin" AS "origin", NULL::text AS "aiRunId",
      'APPOINTMENT' AS "markKind"
    FROM "document" r
    JOIN "document" col ON col."id" = r."parentId"
    WHERE col."type" = 'COLLECTION' AND col."foreignOrigin" IS NOT NULL
      AND r."type" = 'PAGE' AND r."archivedAt" IS NULL AND col."archivedAt" IS NULL
      AND r."workspaceId" IN (SELECT "workspaceId" FROM ws)`;
}

function aiCellBranch(readerId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT
      'ai_cell' AS "kind", v."documentId" AS "subjectId", v."propertyId" AS "propertyId",
      r."workspaceId" AS "workspaceId",
      r."title" AS "label", p."name" AS "columnName",
      'database' AS "placeKind", r."id" AS "placeDocumentId", NULL::text AS "placeConversationId",
      col."id" AS "placeDatabaseId", col."title" AS "placeTitle",
      v."updatedAt" AS "changedAt",
      NULL::text AS "createdById", NULL::text AS "correctedById",
      NULL::boolean AS "fetchedFromUrl", NULL::text AS "screening",
      NULL::text AS "storageKey", NULL::text AS "textDigest", NULL::text AS "descriptionDigest",
      cell."materialOrigin" AS "origin", v."aiRunId" AS "aiRunId",
      'AI_CELL' AS "markKind"
    FROM "document_property_value" v
    JOIN "document" r ON r."id" = v."documentId"
    JOIN "document" col ON col."id" = r."parentId"
    JOIN "database_property" p ON p."id" = v."propertyId"
    LEFT JOIN "ai_run" run ON run."id" = v."aiRunId"
    LEFT JOIN LATERAL (
      SELECT TRUE AS "found", c."materialOrigin", c."materialTrusted"
      FROM "database_ai_fill_cell" c
      WHERE c."aiRunId" = v."aiRunId" AND c."rowId" = v."documentId"
        AND c."propertyId" = v."propertyId"
      ORDER BY c."createdAt" DESC
      LIMIT 1
    ) cell ON TRUE
    WHERE v."aiRunId" IS NOT NULL
      AND r."archivedAt" IS NULL AND col."archivedAt" IS NULL
      AND r."workspaceId" IN (SELECT "workspaceId" FROM ws)
      AND (cell."materialOrigin" IS NOT NULL OR cell."found" IS NULL)
      AND NOT (
        cell."materialOrigin" = 'attachment'
        AND cell."materialTrusted" IS TRUE
        AND run."createdById" = ${readerId}
      )`;
}

/** One page of the list, `limit + 1` rows at most so the caller knows whether another follows. */
export async function listForeignContentRows(
  prisma: PrismaClient,
  input: ForeignContentListInput,
): Promise<ForeignContentListRow[]> {
  const kind = input.subject?.kind ?? input.kind;
  const branches: Prisma.Sql[] = [];
  if (kind === undefined || kind === 'file') branches.push(fileBranch(input.readerId));
  if (kind === undefined || kind === 'appointment') branches.push(appointmentBranch());
  if (kind === undefined || kind === 'ai_cell') branches.push(aiCellBranch(input.readerId));
  const subject =
    input.subject === undefined
      ? Prisma.empty
      : Prisma.sql`AND e."subjectId" = ${input.subject.subjectId}
          AND e."propertyId" = ${input.subject.propertyId}`;
  const workspaceFilter =
    input.workspaceId === undefined
      ? Prisma.empty
      : Prisma.sql`AND m."workspaceId" = ${input.workspaceId}`;
  const q = input.q?.trim() ?? '';
  const search =
    q.length === 0
      ? Prisma.empty
      : Prisma.sql`AND (e."label" ILIKE ${likePattern(q)}
          OR e."placeTitle" ILIKE ${likePattern(q)}
          OR e."columnName" ILIKE ${likePattern(q)})`;
  const state =
    input.state === 'marked'
      ? Prisma.sql`AND mark."id" IS NOT NULL`
      : input.state === 'unmarked'
        ? Prisma.sql`AND mark."id" IS NULL`
        : Prisma.empty;

  return prisma.$queryRaw<ForeignContentListRow[]>(Prisma.sql`
    WITH ws AS (
      SELECT m."workspaceId" FROM "workspace_member" m
      WHERE m."userId" = ${input.readerId} ${workspaceFilter}
    )
    SELECT
      e."kind", e."subjectId", e."propertyId", e."workspaceId", w."name" AS "workspaceName",
      e."label", e."columnName", e."placeKind", e."placeDocumentId", e."placeConversationId",
      e."placeDatabaseId", e."placeTitle", e."changedAt",
      mark."id" AS "markId", mark."fingerprint" AS "markFingerprint", mark."createdAt" AS "markedAt",
      e."createdById", e."correctedById", e."fetchedFromUrl", e."screening", e."storageKey",
      e."textDigest", e."descriptionDigest", e."origin", e."aiRunId"
    FROM (${Prisma.join(branches, ' UNION ALL ')}) e
    JOIN "workspace" w ON w."id" = e."workspaceId"
    LEFT JOIN "foreign_content_mark" mark
      ON mark."userId" = ${input.readerId}
     AND mark."kind"::text = e."markKind"
     AND mark."subjectId" = e."subjectId"
     AND mark."propertyId" = e."propertyId"
    WHERE TRUE
      ${input.workspaceId === undefined ? Prisma.empty : Prisma.sql`AND e."workspaceId" = ${input.workspaceId}`}
      ${subject}
      ${search}
      ${state}
    ORDER BY e."changedAt" DESC, e."kind", e."subjectId", e."propertyId"
    OFFSET ${input.offset}
    LIMIT ${input.limit + 1}
  `);
}
