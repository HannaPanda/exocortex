import { parseUniqueIdQuery, type SearchResult } from '@exocortex/contracts';

import {
  type AttachmentPassageSource,
  pageAtOffset,
  syncAttachmentPassages,
} from './attachment-search-passages';
import { type PassageAnchor } from './chunking';
import { Prisma, type PrismaClient } from './client';
import { hitLocation, type LocatedRow, type StoredSearchBlockMap } from './search-block-map';

export interface SearchQuery {
  workspaceId: string;
  /** Raw user input; the adapter is responsible for sanitizing it. */
  query: string;
  limit: number;
  includeArchived: boolean;
}

export interface IndexDocumentInput {
  documentId: string;
  workspaceId: string;
  title: string;
  /** The page's text, its files' text and, last, its description (`projectedText`). */
  plainText: string;
  /**
   * What the page is for (issue #451), as `plainText` ends with it. The
   * semantic half needs to tell the two apart: the description belongs to the
   * vector of the whole page and into no passage, because a passage is a
   * stretch of the page's own text.
   */
  description?: string | null;
  archivedAt: Date | null;
  /**
   * The headings of `plainText`, so the passages cut out of it can say which
   * section they came from (issue #118).
   *
   * Only the semantic half uses them, and only a caller holding the page's
   * structure can produce them. Absent means "not computed", which is a
   * different thing from a page that has no headings: the first is worth
   * coming back for, the second is not.
   */
  headingAnchors?: readonly PassageAnchor[];
  /**
   * Whether the document is a row of a database (a page under a
   * `COLLECTION`, ADR-011). A row with nothing on it but its title gets no
   * vector (issue #221): a table of ten thousand meals would otherwise carry
   * ten thousand title-only vectors, 63 MB of them, for rows that full-text
   * search finds by title anyway. Absent means "not a row".
   */
  isDatabaseRow?: boolean;
  /**
   * Which block every stretch of `plainText` came from (issue #280), built by
   * `toStoredBlockMap`. Written with the text it indexes, so the two never
   * disagree. Absent means "not computed": the column is cleared, because a
   * map of the previous text would point at the wrong blocks, and the
   * backfill sweep comes back for it.
   */
  blockMap?: StoredSearchBlockMap;
  /**
   * The attachments whose text reaches past what `plainText` carries (issue
   * #387, ADR-112): each file's whole text and how much of it `plainText`
   * already holds. The rest is indexed as passages of its own, so the search
   * sees the whole file. Present means "this is the complete list", and a file
   * missing from it loses its passages; absent leaves them as they are.
   */
  attachmentPassages?: readonly AttachmentPassageSource[];
}

/** The projected text of a page: its own and its files', then its description. */
export function projectedText(text: string, description: string | null | undefined): string {
  if (description == null || description.length === 0) return text;
  return text.length === 0 ? description : `${text}\n\n${description}`;
}

/** `projectedText` taken apart again: the text without the description behind it. */
export function textWithoutDescription(
  projected: string,
  description: string | null | undefined,
): string {
  if (description == null || description.length === 0) return projected;
  if (projected === description) return '';
  const suffix = `\n\n${description}`;
  return projected.endsWith(suffix) ? projected.slice(0, -suffix.length) : projected;
}

/**
 * Search adapter boundary.
 *
 * Application services only ever talk to this interface, so OpenSearch (or any
 * other engine) can be added later without touching them. The semantic half
 * lives beside this one in `semantic-search.ts` (ADR-020) and wraps it.
 */
/**
 * What an adapter can answer on its own.
 *
 * `path` is deliberately not part of it: where a page sits is a property of the
 * document tree, not of the index, and an engine like OpenSearch would have no
 * way to know. The application service fills it in. So is
 * `snippetAttachmentTrust` (issue #356): whether a snippet is a file's text
 * depends on who reads it, and an index knows no reader.
 */
export type SearchHit = Omit<SearchResult, 'path' | 'snippetAttachmentTrust'>;

export interface SearchAdapter {
  /** Identifier reported in the API response, e.g. `postgres`. */
  readonly id: string;
  search(query: SearchQuery): Promise<SearchHit[]>;
  index(input: IndexDocumentInput): Promise<void>;
  remove(documentId: string): Promise<void>;
  healthCheck(): Promise<boolean>;
}

interface SearchRow extends LocatedRow {
  /**
   * Where the hit stands in its attachment's text, for the page of the PDF
   * (issue #387); `null` for a hit on the page itself or one not located.
   */
  hitAttachmentOffset: number | null;
  documentId: string;
  workspaceId: string;
  title: string;
  icon: string | null;
  iconColor: SearchResult['iconColor'];
  type: 'PAGE' | 'COLLECTION' | 'PROJECT';
  snippet: string;
  rank: number;
  archivedAt: Date | null;
  updatedAt: Date;
}

/**
 * Turns free user input into a `tsquery`.
 *
 * Every token is prefix-matched (`:*`) and combined with AND, which matches what
 * users expect from an incremental search box. Special characters are stripped so
 * a stray `&` or `!` cannot produce a syntax error.
 */
export function buildTsQuery(input: string): string {
  const tokens = input
    .toLowerCase()
    .split(/[^\p{Letter}\p{Number}_]+/u)
    .filter((token) => token.length > 0)
    .slice(0, 10);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `${token}:*`).join(' & ');
}

/**
 * What makes a row of `document_search_index` a keyword match, and how well.
 *
 * Shared by the page search below and the passage search of the context
 * compiler (issue #110), so the two can never disagree about which pages the
 * words found: the compiler is meant to cut the same hits finer, not to be a
 * second search algorithm. Both fragments refer to the index table under the
 * alias `index`.
 */
export function keywordMatchSql(query: string): { predicate: Prisma.Sql; rank: Prisma.Sql } {
  const tsQuery = buildTsQuery(query);
  const like = `%${query.trim().toLowerCase()}%`;
  const id = uniqueIdMatchSql(query);
  return {
    predicate: Prisma.sql`(
      (${tsQuery} <> '' AND index."searchVector" @@ to_tsquery('simple', ${tsQuery}))
      OR lower(index."title") LIKE ${like}
      OR similarity(lower(index."title"), lower(${query})) > 0.25
      OR ${id}
    )`,
    rank: Prisma.sql`(
      CASE
        WHEN ${tsQuery} = '' THEN 0
        ELSE ts_rank_cd(index."searchVector", to_tsquery('simple', ${tsQuery}))
      END
      + similarity(lower(index."title"), lower(${query})) * 0.5
      + CASE WHEN ${id} THEN 2 ELSE 0 END
    )`,
  };
}

/**
 * Whether the row is the one a search for its id means (issue #339): "DA-123"
 * finds the row whose UNIQUE_ID column with the prefix "DA" holds 123, a bare
 * "123" the row numbered 123 in a column without prefix. The number is not in
 * the page's text, so the full-text half cannot find it; asked of the value
 * table instead, through its (propertyId, numberValue) index. A query that
 * names no id is `FALSE` and costs nothing.
 */
function uniqueIdMatchSql(query: string): Prisma.Sql {
  const id = parseUniqueIdQuery(query);
  if (id === null) return Prisma.sql`FALSE`;
  return Prisma.sql`index."documentId" IN (
    SELECT value."documentId"
    FROM "document_property_value" AS value
    JOIN "database_property" AS property ON property."id" = value."propertyId"
    WHERE property."type" = 'UNIQUE_ID'
      AND lower(coalesce(property."config"->>'prefix', '')) = ${id.prefix}
      AND value."numberValue" = ${id.value}
  )`;
}

/**
 * Markers `ts_headline` is asked to use instead of `<mark>`, `</mark>` and
 * ` ... ` (issue #280). Private-use characters cannot occur in a page's text
 * the way a literal `<mark>` can, so the first fragment with them stripped is
 * exactly a stretch of `plainText` and can be found in it again. They become
 * the usual markup before the snippet leaves the query.
 */
const HIT_START = '\uE000';
const HIT_STOP = '\uE001';
const FRAGMENT_BREAK = '\uE002';
const HEADLINE_OPTIONS = `StartSel="${HIT_START}", StopSel="${HIT_STOP}", FragmentDelimiter="${FRAGMENT_BREAK}", MaxFragments=2, MaxWords=18, MinWords=5`;

/**
 * The keyword search, with every hit located on its page.
 *
 * Ranking and filtering first, so the headline (the expensive part) is only
 * cut for the rows that are returned. The hit's offset is where the first
 * highlighted word of the first fragment stands in `plainText`, found by
 * searching for the fragment itself; the location is the last unit of the
 * block map starting at or before it (ADR-100). Snippet and location therefore
 * describe the same occurrence of the word, and a fragment that cannot be
 * found again locates nothing rather than something wrong.
 */
function keywordSearchSql(query: SearchQuery): Prisma.Sql {
  const tsQuery = buildTsQuery(query.query);
  const match = keywordMatchSql(query.query);
  const markup = (column: Prisma.Sql): Prisma.Sql =>
    Prisma.sql`replace(replace(replace(${column}, ${HIT_START}::text, '<mark>'), ${HIT_STOP}::text, '</mark>'), ${FRAGMENT_BREAK}::text, ' ... ')`;
  // Where the first highlighted word of a headline stands in the text it was
  // cut from, in characters from 0; `NULL` when it cannot be found again.
  const offsetIn = (text: Prisma.Sql, headline: Prisma.Sql): Prisma.Sql => Prisma.sql`
    CASE
      WHEN strpos(split_part(${headline}, ${FRAGMENT_BREAK}::text, 1), ${HIT_START}::text) = 0 THEN NULL
      ELSE nullif(strpos(${text}, translate(split_part(${headline}, ${FRAGMENT_BREAK}::text, 1), ${HIT_START}::text || ${HIT_STOP}::text, '')), 0)
        - 1 + length(split_part(split_part(${headline}, ${FRAGMENT_BREAK}::text, 1), ${HIT_START}::text, 1))
    END`;
  return Prisma.sql`
    WITH ${attachmentPassageHitsSql(query.workspaceId, tsQuery)},
    ranked AS (
      SELECT
        index."documentId", index."workspaceId", document."title", document."icon",
        document."iconColor", document."type", index."plainText", index."blockMap",
        ${match.rank} AS "rank", index."archivedAt", index."updatedAt"
      FROM "document_search_index" AS index
      JOIN "document" AS document ON document."id" = index."documentId"
      WHERE index."workspaceId" = ${query.workspaceId}
        AND (${query.includeArchived} OR index."archivedAt" IS NULL)
        AND (
          ${match.predicate}
          OR index."documentId" IN (SELECT "documentId" FROM passage_hits)
        )
      ORDER BY "rank" DESC, index."updatedAt" DESC
      LIMIT ${query.limit}
    ),
    -- MATERIALIZED, or PostgreSQL inlines the headline into every place that
    -- reads it, the lookup below included, and cuts it again for each unit of
    -- the map: 850 ms instead of 50 on a page with a large map.
    headlined AS MATERIALIZED (
      SELECT ranked.*,
        CASE WHEN ${tsQuery} = '' THEN NULL ELSE
          ts_headline('simple', ranked."plainText", to_tsquery('simple', ${tsQuery}), ${HEADLINE_OPTIONS}::text)
        END AS "headline"
      FROM ranked
    ),
    positioned AS MATERIALIZED (
      SELECT headlined.*,
        CASE WHEN headlined."blockMap" IS NULL THEN NULL
          ELSE ${offsetIn(Prisma.sql`headlined."plainText"`, Prisma.sql`headlined."headline"`)}
        END AS "matchOffset"
      FROM headlined
    ),
    -- A page the words did not match in its own projection was found through
    -- a passage of an attachment (issue #387): the first matching passage of
    -- the oldest file, chosen before its headline is cut, so only one
    -- headline is ever cut per page.
    picked AS MATERIALIZED (
      SELECT positioned.*, pick."attachmentId" AS "pickAttachmentId", pick."ordinal" AS "pickOrdinal"
      FROM positioned
      LEFT JOIN LATERAL (
        SELECT passage."attachmentId", passage."ordinal"
        FROM "attachment_search_passage" AS passage
        JOIN "attachment" AS file ON file."id" = passage."attachmentId"
        WHERE ${tsQuery} <> ''
          AND (positioned."headline" IS NULL OR strpos(positioned."headline", ${HIT_START}::text) = 0)
          AND passage."documentId" = positioned."documentId"
          AND passage."searchVector" @@ to_tsquery('simple', ${tsQuery})
          AND ${liveAttachmentSql}
        ORDER BY file."createdAt", passage."attachmentId", passage."ordinal"
        LIMIT 1
      ) AS pick ON TRUE
    ),
    passaged AS MATERIALIZED (
      SELECT picked.*,
        passage."startChar" AS "passageStart", passage."blockId" AS "passageBlockId",
        passage."text" AS "passageText", file."filename" AS "passageFilename",
        ts_headline('simple', passage."text", to_tsquery('simple', ${tsQuery}), ${HEADLINE_OPTIONS}::text) AS "passageHeadline"
      FROM picked
      LEFT JOIN "attachment_search_passage" AS passage
        ON passage."attachmentId" = picked."pickAttachmentId" AND passage."ordinal" = picked."pickOrdinal"
      LEFT JOIN "attachment" AS file ON file."id" = picked."pickAttachmentId"
    )
    SELECT
      p."documentId", p."workspaceId", p."title", p."icon", p."iconColor", p."type",
      CASE
        WHEN p."passageHeadline" IS NOT NULL THEN ${markup(Prisma.sql`p."passageHeadline"`)}
        WHEN p."headline" IS NULL THEN left(p."plainText", 200)
        ELSE ${markup(Prisma.sql`p."headline"`)}
      END AS "snippet",
      p."rank", p."archivedAt", p."updatedAt",
      CASE WHEN p."pickAttachmentId" IS NULL THEN unit."blockId" ELSE p."passageBlockId" END AS "hitBlockId",
      CASE WHEN p."pickAttachmentId" IS NULL THEN unit."heading" ELSE NULL END AS "hitHeading",
      CASE WHEN p."pickAttachmentId" IS NULL THEN unit."attachment"
        ELSE jsonb_build_object('id', p."pickAttachmentId", 'n', p."passageFilename")
      END AS "hitAttachment",
      CASE
        WHEN p."pickAttachmentId" IS NOT NULL
          THEN p."passageStart" + ${offsetIn(Prisma.sql`p."passageText"`, Prisma.sql`p."passageHeadline"`)}
        WHEN unit."attachment" IS NOT NULL THEN p."matchOffset" - unit."offset"
        ELSE NULL
      END AS "hitAttachmentOffset"
    FROM passaged AS p
    LEFT JOIN LATERAL (
      SELECT
        u.v::int                                                             AS "offset",
        p."blockMap"->'b'->>(u.i::int - 1)                                   AS "blockId",
        p."blockMap"->'h'->((p."blockMap"->'s'->>(u.i::int - 1))::int)       AS "heading",
        p."blockMap"->'f'->((p."blockMap"->'a'->>(u.i::int - 1))::int)       AS "attachment"
      FROM jsonb_array_elements_text(p."blockMap"->'o') WITH ORDINALITY AS u(v, i)
      WHERE p."matchOffset" IS NOT NULL AND u.v::int <= p."matchOffset"
      ORDER BY u.i DESC
      LIMIT 1
    ) AS unit ON TRUE
    ORDER BY p."rank" DESC, p."updatedAt" DESC
  `;
}

/**
 * A passage counts only while its file is still on the page it was written
 * for and its text is the one it was cut from: a deleted, moved or
 * re-extracting file is left out at once, before any re-index has caught up.
 * Refers to the passage as `passage` and the attachment as `file`.
 */
const liveAttachmentSql = Prisma.sql`(
  file."deletedAt" IS NULL
  AND file."documentId" = passage."documentId"
  AND (
    file."textStatus" = 'READY'
    -- A picture has its description instead of a text (ADR-155).
    OR (file."imageDescription" IS NOT NULL AND NOT file."isCover")
  )
)`;

/**
 * The pages of a workspace whose attachment passages hold the words (issue
 * #387, ADR-112), as the CTE `passage_hits`. One pass over the GIN index of
 * the passages, asked once per search rather than once per page.
 */
function attachmentPassageHitsSql(workspaceId: string, tsQuery: string): Prisma.Sql {
  return Prisma.sql`passage_hits AS MATERIALIZED (
    SELECT DISTINCT passage."documentId"
    FROM "attachment_search_passage" AS passage
    JOIN "attachment" AS file ON file."id" = passage."attachmentId"
    WHERE ${tsQuery} <> ''
      AND passage."workspaceId" = ${workspaceId}
      AND passage."searchVector" @@ to_tsquery('simple', ${tsQuery})
      AND ${liveAttachmentSql}
  )`;
}

/**
 * PostgreSQL full-text search plus trigram-based tolerant title matching.
 *
 * Ranking combines:
 *  * `ts_rank_cd` over the weighted tsvector (title weight A, body weight B)
 *  * trigram similarity on the title, which survives typos
 *
 * Permission filtering happens in SQL: only documents of the given workspace are
 * ever considered, and the caller has already verified membership.
 */
export class PostgresSearchAdapter implements SearchAdapter {
  public readonly id = 'postgres';

  constructor(private readonly prisma: PrismaClient) {}

  async search(query: SearchQuery): Promise<SearchHit[]> {
    const rows = await this.prisma.$queryRaw<SearchRow[]>(keywordSearchSql(query));
    const pages = await this.attachmentPages(rows);

    return rows.map((row, index) => ({
      documentId: row.documentId,
      workspaceId: row.workspaceId,
      title: row.title,
      icon: row.icon,
      iconColor: row.iconColor,
      type: row.type,
      snippet: row.snippet.replace(/\s+/g, ' ').trim(),
      // Where the first highlighted word of the snippet stands (issue #280,
      // ADR-100): its block, the heading above it, or the attachment it is
      // in. All three `null` for a title-only match or an unmapped page.
      ...withPage(hitLocation(row), pages[index] ?? null),
      rank: Number(row.rank),
      archivedAt: row.archivedAt === null ? null : row.archivedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /**
   * The page of the PDF each attachment hit stands on (issue #387, ADR-101),
   * in the order of `rows`. One read of the page starts for all of them. A
   * hand-corrected text has no pages, so its hits name none.
   *
   * The offset of a hit is counted in characters by PostgreSQL and the page
   * starts in UTF-16 units by JavaScript; they differ only by the emoji and
   * other characters outside the basic plane before the hit, which a PDF's
   * text hardly holds, and a difference of a few characters moves a hit to
   * the neighbouring page only when it stands right at the break.
   */
  private async attachmentPages(rows: readonly SearchRow[]): Promise<(number | null)[]> {
    const located = rows.map((row) => {
      const attachment = hitLocation(row).attachment;
      const offset = row.hitAttachmentOffset === null ? null : Number(row.hitAttachmentOffset);
      return attachment === null || offset === null || offset < 0
        ? null
        : { attachmentId: attachment.attachmentId, offset };
    });
    const ids = [...new Set(located.flatMap((hit) => (hit === null ? [] : [hit.attachmentId])))];
    if (ids.length === 0) return rows.map(() => null);
    const files = await this.prisma.attachment.findMany({
      where: { id: { in: ids }, correctedText: null },
      select: { id: true, textPageStarts: true },
    });
    const starts = new Map(files.map((file) => [file.id, file.textPageStarts]));
    return located.map((hit) => {
      if (hit === null) return null;
      const pageStarts = starts.get(hit.attachmentId);
      return pageStarts === undefined ? null : pageAtOffset(pageStarts, hit.offset);
    });
  }

  /** Idempotent upsert of the search projection. */
  async index(input: IndexDocumentInput): Promise<void> {
    await this.prisma.documentSearchIndex.upsert({
      where: { documentId: input.documentId },
      create: {
        documentId: input.documentId,
        workspaceId: input.workspaceId,
        title: input.title,
        plainText: input.plainText,
        archivedAt: input.archivedAt,
        blockMap: blockMapValue(input),
      },
      update: {
        workspaceId: input.workspaceId,
        title: input.title,
        plainText: input.plainText,
        archivedAt: input.archivedAt,
        blockMap: blockMapValue(input),
      },
    });
    if (input.attachmentPassages !== undefined) {
      await syncAttachmentPassages(this.prisma, {
        documentId: input.documentId,
        workspaceId: input.workspaceId,
        sources: input.attachmentPassages,
      });
    }
  }

  async remove(documentId: string): Promise<void> {
    await this.prisma.documentSearchIndex.deleteMany({ where: { documentId } });
    await this.prisma.attachmentSearchPassage.deleteMany({ where: { documentId } });
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}

/** A located hit with the page of its PDF, when it stands in one. */
function withPage(
  location: Pick<SearchHit, 'blockId' | 'section' | 'attachment'>,
  page: number | null,
): Pick<SearchHit, 'blockId' | 'section' | 'attachment'> {
  if (location.attachment === null) return location;
  return { ...location, attachment: { ...location.attachment, page } };
}

/** The column value: the map, or SQL `NULL` for "still owed". */
function blockMapValue(input: IndexDocumentInput): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return input.blockMap === undefined ? Prisma.DbNull : { ...input.blockMap };
}
