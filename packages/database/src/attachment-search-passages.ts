import { createHash } from 'node:crypto';

import { type PrismaClient } from './client';

/**
 * The text of a page's attachments that its search projection has no room for
 * (issue #387, ADR-112).
 *
 * The projection holds a page and the first 200,000 characters of its
 * attachments in one `tsvector`, and PostgreSQL refuses a `tsvector` over one
 * megabyte. A file can hold five million characters (ADR-110), so the rest of
 * it is cut into passages here, each with a vector of its own, and a word in
 * any of them finds the page.
 */

/**
 * How long one passage is, in JavaScript characters. Twenty thousand
 * characters make a `tsvector` of roughly 15 KB, far below the limit even for
 * text without a single repeated word, and `ts_headline` on one is cheap
 * enough to cut a snippet per hit at query time.
 */
export const ATTACHMENT_PASSAGE_CHARS = 20_000;

/**
 * How far consecutive passages overlap, so that two words standing on either
 * side of a cut still find their page together.
 */
export const ATTACHMENT_PASSAGE_OVERLAP_CHARS = 400;

/** How far back a cut may move to land on whitespace rather than inside a word. */
const CUT_LOOKBACK_CHARS = 1_000;

export interface AttachmentPassage {
  ordinal: number;
  /** Where the passage starts in the file's text, in UTF-16 units. */
  startChar: number;
  text: string;
}

/**
 * The passages of `text` from `fromChar` on. Every cut lands on whitespace
 * when there is some within reach, so a word is never split in two; the next
 * passage starts a little before the cut, so a phrase across it still
 * matches. Nothing to cut gives no passages.
 */
export function cutAttachmentPassages(text: string, fromChar: number): AttachmentPassage[] {
  const passages: AttachmentPassage[] = [];
  let start = Math.max(0, fromChar);
  while (start < text.length) {
    let end = Math.min(text.length, start + ATTACHMENT_PASSAGE_CHARS);
    if (end < text.length) end = cutAt(text, start, end);
    passages.push({ ordinal: passages.length, startChar: start, text: text.slice(start, end) });
    if (end >= text.length) break;
    start = Math.max(start + 1, backToWordStart(text, end - ATTACHMENT_PASSAGE_OVERLAP_CHARS));
  }
  return passages;
}

/** The last whitespace before `end` within reach, or `end` itself; never inside a surrogate pair. */
function cutAt(text: string, start: number, end: number): number {
  const floor = Math.max(start + 1, end - CUT_LOOKBACK_CHARS);
  for (let index = end; index > floor; index -= 1) {
    if (/\s/u.test(text.charAt(index))) return index;
  }
  return isLowSurrogate(text.charCodeAt(end)) ? end - 1 : end;
}

/** The start of the word `index` stands in, so an overlap never begins mid-word. */
function backToWordStart(text: string, index: number): number {
  let at = Math.max(0, index);
  const floor = Math.max(0, at - CUT_LOOKBACK_CHARS);
  while (at > floor && !/\s/u.test(text.charAt(at - 1))) at -= 1;
  return isLowSurrogate(text.charCodeAt(at)) ? at - 1 : at;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The page of a PDF that `offset` stands on (ADR-101): the last page whose
 * start is placed at or before it. `textPageStarts` holds `-1` for a page
 * that could not be placed, and is empty for a file without pages, which
 * gives `null`.
 */
export function pageAtOffset(textPageStarts: readonly number[], offset: number): number | null {
  let page: number | null = null;
  textPageStarts.forEach((start, index) => {
    if (start >= 0 && start <= offset) page = index + 1;
  });
  return page;
}

/** One file of a page whose text reaches past the projection. */
export interface AttachmentPassageSource {
  attachmentId: string;
  /** The text every reader uses: the correction, or else the machine result. */
  text: string;
  /** How much of `text` the page's projection already holds. */
  fromChar: number;
  /** The block of the page showing the file, if one does. */
  blockId: string | null;
}

/** Identifies the passages a source produces, so an unchanged file is never cut twice. */
export function attachmentPassageHash(source: Pick<AttachmentPassageSource, 'text' | 'fromChar'>) {
  return createHash('sha256').update(`${source.fromChar}\u0000`).update(source.text).digest('hex');
}

/** What a sync did, for the log line of the job that asked for it. */
export interface AttachmentPassageSync {
  written: number;
  kept: number;
  removedFiles: number;
}

/**
 * Makes the stored passages of a page exactly those of `sources`.
 *
 * Indexing runs on every materialization of the page, so the common case is a
 * page edited beside a long PDF that has not changed: the stored hash matches
 * and nothing is written (a stored generated `tsvector` is recomputed on every
 * update of its row, so even a changed `blockId` is written only when it
 * really changed). A file no longer on the page loses its passages, whichever
 * page they were written for; a file moved here takes its passages along.
 */
export async function syncAttachmentPassages(
  prisma: PrismaClient,
  input: { documentId: string; workspaceId: string; sources: readonly AttachmentPassageSource[] },
): Promise<AttachmentPassageSync> {
  const wanted = new Set(input.sources.map((source) => source.attachmentId));
  const removed = await prisma.attachmentSearchPassage.deleteMany({
    where: { documentId: input.documentId, attachmentId: { notIn: [...wanted] } },
  });

  const stored = await prisma.attachmentSearchPassage.findMany({
    where: { attachmentId: { in: [...wanted] }, ordinal: 0 },
    select: { attachmentId: true, documentId: true, sourceHash: true, blockId: true },
  });
  const storedById = new Map(stored.map((row) => [row.attachmentId, row]));

  let written = 0;
  let kept = 0;
  for (const source of input.sources) {
    const hash = attachmentPassageHash(source);
    const previous = storedById.get(source.attachmentId);
    if (previous?.sourceHash === hash && previous.documentId === input.documentId) {
      kept += 1;
      if (previous.blockId !== source.blockId) {
        await prisma.attachmentSearchPassage.updateMany({
          where: { attachmentId: source.attachmentId },
          data: { blockId: source.blockId },
        });
      }
      continue;
    }
    const passages = cutAttachmentPassages(source.text, source.fromChar);
    await prisma.$transaction([
      prisma.attachmentSearchPassage.deleteMany({ where: { attachmentId: source.attachmentId } }),
      prisma.attachmentSearchPassage.createMany({
        data: passages.map((passage) => ({
          attachmentId: source.attachmentId,
          ordinal: passage.ordinal,
          documentId: input.documentId,
          workspaceId: input.workspaceId,
          startChar: passage.startChar,
          text: passage.text,
          sourceHash: hash,
          blockId: source.blockId,
        })),
      }),
    ]);
    written += passages.length;
  }
  return { written, kept, removedFiles: removed.count };
}
