import {
  ATTACHMENT_SEARCH_TEXT_MAX_CHARS,
  type QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import {
  type AttachmentPassageSource,
  type PassageAnchor,
  type PrismaClient,
  projectedText,
  type SearchAdapter,
  type SearchBlockMapUnit,
  type StoredSearchBlockMap,
  toStoredBlockMap,
} from '@exocortex/database';
import {
  blocksShowingAttachments,
  plainTextBlockMap,
  plainTextHeadingAnchors,
} from '@exocortex/editor';
import { type JobContext } from '@exocortex/queue';

import { asProseMirrorDocument } from './document-links';

export interface IndexingDependencies {
  prisma: PrismaClient;
  search: SearchAdapter;
  /** Read only for a page with a described picture (issue #463). */
  settings: (workspaceId: string) => Promise<Pick<Settings, 'search.describePictures'>>;
}

/**
 * Keeps the search projection in sync with a document.
 *
 * Idempotent by construction: the projection is a full upsert of the current
 * state, so replaying the job produces the same row. Deleted documents remove
 * their projection.
 */
export function createIndexDocumentProcessor(dependencies: IndexingDependencies) {
  const { prisma, search, settings } = dependencies;

  return async ({
    payload,
    logger,
    reportProgress,
  }: JobContext<typeof QUEUE_NAMES.searchIndexing>): Promise<void> => {
    await reportProgress(10, 'indexing');

    const document = await prisma.document.findUnique({
      where: { id: payload.documentId },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        description: true,
        archivedAt: true,
        type: true,
        parent: { select: { type: true } },
        content: { select: { plainText: true, proseMirrorJson: true } },
        attachments: {
          where: {
            deletedAt: null,
            OR: [{ textStatus: 'READY' }, { imageDescription: { not: null }, isCover: false }],
          },
          // Oldest first, so which attachments fit inside the budget below is
          // stable across runs rather than shuffling on every reindex.
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            filename: true,
            extractedText: true,
            correctedText: true,
            imageDescription: true,
          },
        },
      },
    });

    if (document === null) {
      await search.remove(payload.documentId);
      logger.info('Removed search projection for a deleted document', {
        documentId: payload.documentId,
      });
      await reportProgress(100, 'removed');
      return;
    }

    // A page without materialized content is still findable by its title.
    const pageText = document.content?.plainText ?? '';
    const attachments = collectAttachmentText(
      document.attachments,
      document.attachments.some((file) => file.imageDescription !== null) &&
        document.type !== 'PROJECT' &&
        (await settings(document.workspaceId))['search.describePictures'],
    );
    const attachmentText = attachments.text;
    const text = attachmentText.length === 0 ? pageText : `${pageText}\n\n${attachmentText}`;
    const plainText = projectedText(text, document.description);
    const blockMap = blockMapOf({
      proseMirrorJson: document.content?.proseMirrorJson,
      pageText,
      plainText,
      attachments,
      descriptionLength: document.description?.length ?? 0,
    });
    if (blockMap.textDiffers) {
      logger.warn('Stored plain text differs from its JSON; page text left unlocated', {
        documentId: document.id,
      });
    }

    const shown =
      attachments.overflow.length === 0
        ? new Map<string, string>()
        : blocksShownOf(document.content?.proseMirrorJson);

    try {
      await search.index({
        documentId: document.id,
        workspaceId: document.workspaceId,
        title: document.title,
        plainText,
        description: document.description,
        archivedAt: document.archivedAt,
        ...(blockMap.map === undefined ? {} : { blockMap: blockMap.map }),
        isDatabaseRow: document.parent?.type === 'COLLECTION',
        // The rest of every file the projection had no room for (issue #387).
        attachmentPassages: attachments.overflow.map((source) => ({
          ...source,
          blockId: shown.get(source.attachmentId) ?? null,
        })),
        headingAnchors: headingAnchorsOf(
          document.content?.proseMirrorJson,
          pageText,
          attachmentText.length > 0,
        ),
      });
    } catch (error) {
      // The page was deleted between the read above and the write (issue
      // #386): the projection's foreign key refuses the row. That is the
      // outcome a deleted page should have, not a failure to retry.
      if (!(await documentGone(prisma, document.id))) throw error;
      await search.remove(document.id);
      logger.info('Document deleted while it was being indexed; nothing to index', {
        documentId: document.id,
      });
      await reportProgress(100, 'removed');
      return;
    }

    await reportProgress(100, 'done');
    logger.debug('Search projection updated', {
      documentId: document.id,
      reason: payload.reason,
      attachmentTextChars: attachmentText.length,
      attachmentPassageFiles: attachments.overflow.length,
    });
  };
}

async function documentGone(prisma: PrismaClient, documentId: string): Promise<boolean> {
  const row = await prisma.document.findUnique({ where: { id: documentId }, select: { id: true } });
  return row === null;
}

/**
 * The headings of the indexed text, so a semantic hit can name its section
 * (issue #118).
 *
 * Read off the stored ProseMirror JSON rather than off the canonical Yjs
 * state: indexing runs on every save, and deserializing a 2.9 million
 * character page for a list of headings would make it the expensive half of
 * the job. `undefined` when there is no materialized JSON yet, which is not
 * the same as a page without headings -- the passages then keep saying
 * nothing, and materialization enqueues another index shortly.
 *
 * Attachment text hangs behind the page text under no heading of the page, so
 * it gets the marker that ends the last section rather than being attributed
 * to it.
 */
function headingAnchorsOf(
  proseMirrorJson: unknown,
  pageText: string,
  hasAttachmentText: boolean,
): readonly PassageAnchor[] | undefined {
  const document = asProseMirrorDocument(proseMirrorJson);
  if (document === null) return undefined;
  const anchors: PassageAnchor[] = plainTextHeadingAnchors(document);
  if (hasAttachmentText) anchors.push({ offset: pageText.length, blockId: null, path: [] });
  return anchors;
}

/** Which block of the page shows each attachment, by attachment id. */
function blocksShownOf(proseMirrorJson: unknown): Map<string, string> {
  const document = asProseMirrorDocument(proseMirrorJson);
  return document === null ? new Map<string, string>() : blocksShowingAttachments(document);
}

interface AttachmentTextSegment {
  attachmentId: string;
  filename: string;
  /** Where this attachment's text starts in the joined attachment text. */
  offset: number;
}

/**
 * Which block every stretch of the indexed text came from (issue #280).
 *
 * Read off the stored ProseMirror JSON for the reason `headingAnchorsOf`
 * gives. The map is only trusted when the JSON renders to exactly the stored
 * plain text; when it does not, the page's own text stays unlocated rather
 * than located against a different version of the page, and the next
 * materialization indexes it again anyway. Attachment text is located by
 * file, at the block that shows it when there is one.
 *
 * `map` is absent when the page has text but no materialized JSON yet: that
 * is "still owed", which the backfill sweep and the next materialization
 * both come back for.
 */
function blockMapOf(input: {
  proseMirrorJson: unknown;
  pageText: string;
  plainText: string;
  attachments: { text: string; segments: readonly AttachmentTextSegment[] };
  descriptionLength: number;
}): { map: StoredSearchBlockMap | undefined; textDiffers: boolean } {
  const document = asProseMirrorDocument(input.proseMirrorJson);
  if (document === null && input.pageText.length > 0) return { map: undefined, textDiffers: false };

  const page = document === null ? null : plainTextBlockMap(document);
  const textDiffers = page !== null && page.text !== input.pageText;
  const units: SearchBlockMapUnit[] =
    page === null || textDiffers
      ? []
      : page.units.map((unit) => ({
          offset: unit.offset,
          blockId: unit.blockId,
          heading: unit.heading < 0 ? null : unit.heading,
          attachment: null,
        }));

  const shown = document === null ? new Map<string, string>() : blocksShowingAttachments(document);
  const base = input.pageText.length + 2;
  input.attachments.segments.forEach((segment, index) => {
    units.push({
      offset: base + segment.offset,
      blockId: shown.get(segment.attachmentId) ?? null,
      heading: null,
      attachment: index,
    });
  });

  // The description stands behind everything else and in no block (issue
  // #451); without a unit of its own a hit in it would name the last block.
  if (input.descriptionLength > 0) {
    units.push({
      offset: input.plainText.length - input.descriptionLength,
      blockId: null,
      heading: null,
      attachment: null,
    });
  }

  return {
    map: toStoredBlockMap({
      text: input.plainText,
      units,
      headings: page === null || textDiffers ? [] : page.headings,
      attachments: input.attachments.segments,
    }),
    textDiffers,
  };
}

/**
 * The text of a page's attachments, as the search projection carries it
 * (issue #101).
 *
 * Until now the projection held only what was written on the page, so a PDF
 * could be found by its file name and by nothing inside it -- although the text
 * had been extracted, stored and served to the AI for over a month. This is the
 * missing half: what a person can read in an attachment, they can now search
 * for.
 *
 * The human correction wins over the machine result, the same order every other
 * reader uses: somebody who fixed a garbled scan fixed it for the search too.
 * The budget is shared and spent oldest first rather than divided per
 * attachment, so one long PDF beside three short ones is not cut to a quarter
 * for the sake of symmetry. Where each file's text starts is kept, so a hit in
 * it can name the file (issue #280).
 *
 * What does not fit is no longer lost (issue #387, ADR-112): every file whose
 * text reaches past the budget is handed back in `overflow`, with how much of
 * it the projection holds, and its rest is indexed as passages of its own.
 *
 * A picture has no text of its own; what a vision model saw in it stands in
 * for it where the workspace wants its pictures found (issue #463, ADR-155).
 */
function collectAttachmentText(
  attachments: readonly {
    id: string;
    filename: string;
    extractedText: string | null;
    correctedText: string | null;
    imageDescription: string | null;
  }[],
  withPictures: boolean,
): {
  text: string;
  segments: AttachmentTextSegment[];
  overflow: Omit<AttachmentPassageSource, 'blockId'>[];
} {
  const parts: string[] = [];
  const segments: AttachmentTextSegment[] = [];
  const overflow: Omit<AttachmentPassageSource, 'blockId'>[] = [];
  let at = 0;
  let remaining = ATTACHMENT_SEARCH_TEXT_MAX_CHARS;
  for (const attachment of attachments) {
    const text =
      attachment.correctedText ??
      attachment.extractedText ??
      (withPictures ? attachment.imageDescription : null);
    if (text === null || text.length === 0) continue;
    const carried = Math.min(text.length, remaining);
    if (carried < text.length) {
      overflow.push({ attachmentId: attachment.id, text, fromChar: carried });
    }
    if (carried === 0) continue;
    const part = text.slice(0, carried);
    segments.push({ attachmentId: attachment.id, filename: attachment.filename, offset: at });
    parts.push(part);
    at += part.length + 2;
    remaining -= carried;
  }
  return { text: parts.join('\n\n'), segments, overflow };
}
