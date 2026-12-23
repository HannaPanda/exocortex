import {
  type AttachmentTrust,
  attachmentTrustFor,
  combineAttachmentTrust,
  type ExcerptAttachmentTrust,
  screeningFromColumn,
} from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';
import { validFileMarks } from './foreign-marks';
import { projectedText } from './search';

/**
 * Whether the excerpts shown beside pages hold text out of their attached
 * files (issue #356, ADR-030, ADR-096).
 *
 * The search projection carries a page's attachment text behind the page's
 * own (ADR-050), so a keyword snippet, a semantic passage and the opening of a
 * short page can all be a stretch of a PDF. That text is foreign in the sense
 * of ADR-030 wherever it is read, not only through `exo_attachment_read_text`,
 * so every answer that shows such an excerpt says so, and the built-in AI's
 * tool loop fences it and closes writing the same way reading the file does.
 *
 * The test is the one the context compiler applies to its passages
 * (`PostgresPassageSearch`): an excerpt counts as the page's own only when
 * every fragment of it stands in the page's own text right now. It is asked
 * only of pages that have a file with text at all, which is most of the
 * reason it costs nothing on an ordinary search. Whatever cannot be shown to
 * be the page's own is treated as the files' -- a stale snippet of an edited
 * page included -- because the mistake in that direction is a refused write,
 * and the other one is an instruction nobody fenced.
 */

/** What an answer shows beside a page. */
export interface PageExcerpt {
  documentId: string;
  snippet: string;
}

/** The fragments of a snippet, without highlighting and with whitespace folded. */
export function excerptFragments(snippet: string): string[] {
  return snippet
    .replace(/<\/?mark>/g, '')
    .split(' ... ')
    .map((fragment) => fragment.replace(/\s+/g, ' ').trim())
    .filter((fragment) => fragment.length > 0);
}

/** True when every fragment of `snippet` stands in `pageText`; an empty snippet shows nothing. */
export function excerptStandsInText(snippet: string, pageText: string): boolean {
  const fragments = excerptFragments(snippet);
  if (fragments.length === 0) return true;
  const folded = pageText.replace(/\s+/g, ' ');
  return fragments.every((fragment) => folded.includes(fragment));
}

interface FileRow {
  id: string;
  documentId: string;
  createdById: string;
  textCorrectedById: string | null;
  corrected: boolean;
  screening: string | null;
  fetchedFromUrl: boolean;
}

/**
 * The trust of each excerpt for `readerId`, in the order given: `null` for
 * the page's own text, otherwise the combined trust of the page's files.
 */
export async function excerptAttachmentTrust(
  prisma: PrismaClient,
  readerId: string,
  excerpts: readonly PageExcerpt[],
): Promise<ExcerptAttachmentTrust[]> {
  const pageIds = [
    ...new Set(
      excerpts
        .filter((excerpt) => excerptFragments(excerpt.snippet).length > 0)
        .map((excerpt) => excerpt.documentId),
    ),
  ];
  if (pageIds.length === 0) return excerpts.map(() => null);

  // Every file with text, not only the ones the projection holds right now:
  // a re-extracted file can still be in a projection that has not been rebuilt
  // yet, and counting one too many only costs a refused write. A file in the
  // trash keeps its text (issue #413) and counts until the projection was
  // rebuilt after it went there, and for an hour in any case, because a
  // rebuild under way at that moment may still have read it.
  const files = await prisma.$queryRaw<FileRow[]>(Prisma.sql`
    SELECT
      a."id", a."documentId", a."createdById", a."textCorrectedById",
      (a."correctedText" IS NOT NULL) AS "corrected",
      a."screening"::text AS "screening", a."fetchedFromUrl"
    FROM "attachment" a
    LEFT JOIN "document_search_index" i ON i."documentId" = a."documentId"
    WHERE a."documentId" = ANY(${pageIds}::text[])
      AND (
        COALESCE(a."correctedText", a."extractedText") IS NOT NULL
        -- What a vision model read off a picture is the file's as well (ADR-155).
        OR (a."imageDescription" IS NOT NULL AND NOT a."isCover")
        -- Gone for good, so its words are too, but the projection may still
        -- hold them until it was rebuilt; the times below say how long.
        OR (a."deletedAt" IS NOT NULL AND NOT a."isCover")
      )
      AND (
        a."deletedAt" IS NULL
        OR a."deletedAt" > (now() AT TIME ZONE 'UTC') - INTERVAL '1 hour'
        OR i."updatedAt" < a."deletedAt"
      )
  `);
  if (files.length === 0) return excerpts.map(() => null);

  // A file the reader marked as safe counts as trusted for them (issue #430).
  const marked = await validFileMarks(
    prisma,
    readerId,
    files.map((file) => file.id),
  );
  const trustByPage = new Map<string, AttachmentTrust[]>();
  for (const file of files) {
    const trust = attachmentTrustFor({
      createdById: file.createdById,
      readerId,
      correctedById: file.corrected ? file.textCorrectedById : null,
      fetchedFromUrl: file.fetchedFromUrl,
      screening: screeningFromColumn(file.screening),
      markedSafe: marked.has(file.id),
    });
    trustByPage.set(file.documentId, [...(trustByPage.get(file.documentId) ?? []), trust]);
  }

  const contents = await prisma.documentContent.findMany({
    where: { documentId: { in: [...trustByPage.keys()] } },
    select: { documentId: true, plainText: true, document: { select: { description: true } } },
  });
  // The description is the page's own words too (issue #451).
  const pageText = new Map(
    contents.map((row) => [
      row.documentId,
      projectedText(row.plainText ?? '', row.document.description),
    ]),
  );

  return excerpts.map((excerpt) => {
    const trusts = trustByPage.get(excerpt.documentId);
    if (trusts === undefined) return null;
    if (excerptStandsInText(excerpt.snippet, pageText.get(excerpt.documentId) ?? '')) return null;
    return combineAttachmentTrust(trusts);
  });
}
