import {
  type DocumentTextExtractor,
  mergeDocumentTextMetadata,
  OfficeExtractionRefused,
  type PdfDocumentInfoReader,
} from '@exocortex/ai';
import {
  type AiUsage,
  ATTACHMENT_TEXT_MAX_CHARS,
  attachmentTextEngine,
  type AttachmentTextErrorCode,
  type DocumentTextMetadata,
  isAttachmentTextErrorCode,
  keptPageStarts,
  QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';
import { type JobContext, type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { type RunBilling } from '../ai-key';
import { screenAttachment } from '../attachment-screening';
import { hostedPdfWanted, type PdfEngine } from '../pdf-engine';
import { type WorkspaceDecisions } from '../workspace-decisions';

import { createImageRunRecorder, type ImageRunRecorder } from './image-run';
import { createPictureDescription, type PictureDescriberFactory } from './picture-search';

/** How long a PDF waits for a failing text engine before it is given up (issue #384). */
export const EXTRACTION_WAIT_MAX_MS = 24 * 60 * 60 * 1000;
const EXTRACTION_RETRY_MIN_GAP_MS = 2 * 60 * 1000;
const EXTRACTION_RETRY_MAX_GAP_MS = 2 * 60 * 60 * 1000;

/**
 * When a waiting PDF is tried next, or null once it has waited 24 hours.
 *
 * The gap is as long as the wait so far, between two minutes and two hours:
 * a container restarting is read within minutes, a night-long outage costs
 * one attempt every two hours, and the last attempt falls on the 24th hour.
 * Pure, so the schedule is tested without a clock.
 */
export function nextExtractionRetry(waitingSince: Date, now: Date): Date | null {
  const waited = now.getTime() - waitingSince.getTime();
  if (waited >= EXTRACTION_WAIT_MAX_MS) return null;
  const gap = Math.min(Math.max(waited, EXTRACTION_RETRY_MIN_GAP_MS), EXTRACTION_RETRY_MAX_GAP_MS);
  return new Date(Math.min(now.getTime() + gap, waitingSince.getTime() + EXTRACTION_WAIT_MAX_MS));
}

export interface AttachmentTextDependencies {
  prisma: PrismaClient;
  storage: ObjectStorage;
  queues: QueueRegistry;
  /**
   * Engines to try in order, derived from the current settings. Empty when
   * nothing is configured (D6's "unconfigured" seam).
   *
   * The order is what turns a scanned PDF from a dead end into a result: the
   * OpenRouter engine returns nothing for a scan, and Docling behind it reads
   * the same file through OCR.
   */
  extractors: (
    settings: Settings,
    workspaceId: string,
  ) => readonly PdfEngine[] | Promise<readonly PdfEngine[]>;
  /**
   * The local converter for the office formats (issue #38).
   *
   * Not part of the chain above and not a chain of its own: there is exactly
   * one engine that reads a docx here, so a document it refuses is a settled
   * answer rather than a reason to try something else.
   */
  officeExtractor: DocumentTextExtractor;
  /**
   * Reads the PDF's own metadata dictionary locally, before any engine runs.
   *
   * Separate from the chain on purpose. It produces no text, so it must not
   * make an unconfigured deployment look configured; and it must not depend on
   * which engine wins, because only one of the two engines ever reported the
   * dictionary, which used to make the free local engine the expensive choice.
   */
  documentInfo: PdfDocumentInfoReader;
  settings: (workspaceId?: string) => Promise<Settings>;
  /**
   * Who answers the screening question about the extracted text (ADR-096),
   * paid like the extraction itself; `null` when there is nobody to ask,
   * which leaves every file foreign.
   */
  decisionsIn: WorkspaceDecisions | null;
  /**
   * Writes the `ai_run` row for a call of a paid engine (issue #384). The
   * hosted engine is paid by the length of the document, so it is accounted
   * for like a picture: one row per call, written when it is over. Absent,
   * the picture's recorder writes it; a test hands in its own.
   */
  recordRun?: ImageRunRecorder;
  /** Who describes a picture for the search (issue #463); `null` when nobody can. */
  describePicture?: PictureDescriberFactory | null;
}

/**
 * Extracts and caches the text of an attachment (D6, issue #38).
 *
 * Two engines behind one job, chosen by MIME type: a PDF goes through the
 * chain of PDF engines, and the office formats go to the local converter. The
 * split is `attachmentTextEngine` in the contracts, so the worker and the four
 * places in the API that ask "can this file have text at all" cannot drift.
 *
 * Idempotent, following `materialize-document.ts`: a `READY` attachment is
 * never re-extracted, even by a retried job -- with one deliberate exception.
 * `reason: 'forced'` is the explicit "no, really, again" from
 * `AttachmentsService.forceReextract` (issue #2): a successful extraction can
 * still be a *wrong* one (OCR misreads, a table falls apart), and until now
 * the only way out was deleting the attachment and re-uploading it. Every
 * other reason leaves a `READY` attachment alone.
 *
 * A correction living in `correctedText` is never touched by this job, forced
 * or not: only a human write (`AttachmentsService.correctText`) may set or
 * clear it, so a re-extraction can refresh the machine result without ever
 * discarding what someone fixed by hand.
 *
 * `exo_attachment_read_text` (the MCP/AI-facing read path) never extracts on
 * its own -- it only reads this cache or reports `pending`, which is what
 * keeps that surface fast and Redis-free.
 */
export function createAttachmentTextProcessor(dependencies: AttachmentTextDependencies) {
  const { prisma } = dependencies;
  const describePicture = createPictureDescription(dependencies);

  return async ({
    payload,
    logger,
  }: JobContext<typeof QUEUE_NAMES.attachmentText>): Promise<void> => {
    const attachment = await prisma.attachment.findUnique({ where: { id: payload.attachmentId } });
    if (attachment === null || attachment.deletedAt !== null) {
      logger.info('Skipping attachment text extraction: attachment missing or deleted', {
        attachmentId: payload.attachmentId,
      });
      return;
    }

    // Nothing to extract: only the question about the text the row has
    // (ADR-096), after a correction or for a row from before the screening.
    if (payload.reason === 'screen') {
      await screenStoredText({ dependencies, attachment, payload, logger });
      return;
    }

    if (payload.reason === 'describe') {
      await describePicture({ attachment, payload, logger });
      return;
    }

    if (attachment.textStatus === 'READY' && payload.reason !== 'forced') {
      // Idempotency: a retried job must not re-extract, unless it was asked to.
      logger.info('Skipping attachment text extraction: already ready', {
        attachmentId: attachment.id,
      });
      return;
    }

    // Asked before anything about engines, which is the other way round from
    // how this used to run: a PNG on a deployment with no PDF engine was told
    // "PDF extraction is not configured" and left in FAILED, where the file
    // bar then offered a retry that could never do anything. What kind of file
    // this is does not depend on what is configured.
    const engine = attachmentTextEngine(attachment.mimeType);
    if (engine === null) {
      await prisma.attachment.update({
        where: { id: attachment.id },
        data: { textStatus: 'NOT_APPLICABLE' },
      });
      return;
    }

    const settings = await dependencies.settings(payload.workspaceId);

    const outcome =
      engine === 'pdf'
        ? await extractFromPdf({ dependencies, attachment, settings, payload, logger })
        : await extractFromOffice({ dependencies, attachment, settings, payload, logger });

    if (outcome === 'unavailable') return;

    const written = await prisma.attachment.update({
      where: { id: attachment.id },
      // Every settled outcome ends a wait (issue #384); a new wait sets both again.
      data: { textWaitingSince: null, textRetryAt: null, ...outcome },
    });
    // Still waiting for the engine: nothing was learned, nothing to index.
    if (written.textStatus === 'PENDING') return;
    // A new text is a new question (ADR-096): the answer about the last one
    // says nothing about this one. A correction stays the text readers see,
    // so it is what gets asked about when there is one.
    if (written.textStatus === 'READY') {
      await screenStoredText({ dependencies, attachment: written, payload, logger });
    }

    // What is findable about the page changed, although the page did not
    // (issue #101). Enqueued for a failure as well: the previous run may have
    // put text in the index that this one just invalidated.
    if (attachment.documentId !== null) {
      await dependencies.queues.enqueue(QUEUE_NAMES.searchIndexing, {
        correlationId: payload.correlationId,
        documentId: attachment.documentId,
        workspaceId: attachment.workspaceId,
        reason: 'attachment_text',
      });
    }
  };
}

/** Screens the text a reader of this row would get: the correction, else the machine result. */
async function screenStoredText(input: {
  dependencies: AttachmentTextDependencies;
  attachment: {
    id: string;
    extractedText: string | null;
    correctedText: string | null;
    imageDescription: string | null;
  };
  payload: JobContext<typeof QUEUE_NAMES.attachmentText>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.attachmentText>['logger'];
}): Promise<void> {
  const text =
    input.attachment.correctedText ??
    input.attachment.extractedText ??
    input.attachment.imageDescription;
  if (text === null) return;
  // The screening question goes to OpenRouter; a workspace that does not allow
  // OpenRouter to see its content (issue #406, stage 4) or has nobody to pay
  // (issue #418) gets no question, and its file stays foreign (ADR-096).
  const settings = await input.dependencies.settings(input.payload.workspaceId);
  const allowed = settings['ai.providerOpenrouterAllowed'];
  await screenAttachment({
    prisma: input.dependencies.prisma,
    decisions: allowed
      ? ((await input.dependencies.decisionsIn?.(input.payload.workspaceId)) ?? null)
      : null,
    attachmentId: input.attachment.id,
    text,
    correlationId: input.payload.correlationId,
    logger: input.logger,
  });
}

/**
 * What an engine decided, in the shape the attachment row is written with.
 *
 * `unavailable` is the one outcome that writes nothing at all, because it was
 * already written: the engine reported a configuration problem and said so on
 * the row itself before returning.
 */
type ExtractionOutcome = Prisma.AttachmentUpdateInput | 'unavailable';

interface EngineContext {
  dependencies: AttachmentTextDependencies;
  attachment: {
    id: string;
    workspaceId: string;
    documentId: string | null;
    createdById: string;
    filename: string;
    mimeType: string;
    byteSize: number;
    storageKey: string;
    textWaitingSince: Date | null;
  };
  settings: Settings;
  payload: JobContext<typeof QUEUE_NAMES.attachmentText>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.attachmentText>['logger'];
}

/** Reads the object once, whichever engine is about to be handed it. */
async function readAttachment(context: EngineContext): Promise<Buffer> {
  // Anything from here on (a network error, a storage read failure) is left to
  // bubble so BullMQ applies the configured retry policy -- FAILED is reserved
  // for outcomes that will not change on retry.
  const stream = await context.dependencies.storage.getObject({
    key: context.attachment.storageKey,
  });
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function extractFromPdf(context: EngineContext): Promise<ExtractionOutcome> {
  const { dependencies, attachment, settings, payload, logger } = context;
  const extractors = await dependencies.extractors(settings, attachment.workspaceId);

  if (extractors.length === 0 || !settings['ai.pdfExtractionEnabled']) {
    const ownKeyMissing =
      settings['ai.pdfExtractionEnabled'] &&
      !settings['ai.deploymentKeyAllowed'] &&
      settings['ai.providerOpenrouterAllowed'] &&
      hostedPdfWanted(settings);
    await dependencies.prisma.attachment.update({
      where: { id: attachment.id },
      data: {
        textStatus: 'FAILED',
        textExtractionError: ownKeyMissing
          ? 'No key of this workspace may pay for the hosted PDF reader'
          : 'PDF extraction is not configured',
        textErrorCode: (ownKeyMissing
          ? 'ownKeyRequired'
          : 'pdfDisabled') satisfies AttachmentTextErrorCode,
        textTruncated: false,
        textWaitingSince: null,
        textRetryAt: null,
      },
    });
    logger.info('Attachment text extraction unavailable', { attachmentId: attachment.id });
    return 'unavailable';
  }

  if (attachment.byteSize > settings['ai.pdfMaxBytes']) {
    logger.info('Skipping attachment text extraction: PDF too large', {
      attachmentId: attachment.id,
      byteSize: attachment.byteSize,
    });
    return {
      textStatus: 'FAILED',
      textExtractionError: `PDF exceeds the configured size limit (${attachment.byteSize} > ${settings['ai.pdfMaxBytes']} bytes)`,
      textErrorCode: 'tooLarge' satisfies AttachmentTextErrorCode,
      textTruncated: false,
    };
  }

  const data = await readAttachment(context);

  // Read from the file itself, so it is known whatever the engines do -- and
  // known even when all of them fail.
  const localInfo = await dependencies.documentInfo.read({
    data,
    correlationId: payload.correlationId,
  });

  // Each engine gets the whole document, and every attempt's metadata is
  // joined with the locally read dictionary below: the three sources see
  // different things (the file carries the title and the dates, Docling
  // reports the layout and whether OCR ran).
  const { text, winner, pageStarts, truncated, attempted, firstError } = await runExtractorChain(
    extractors,
    { data, filename: attachment.filename, correlationId: payload.correlationId },
    logger,
    attachment.id,
    (usage, billing) => recordExtractionRun(context, usage, billing),
  );

  // Every engine threw: nothing was learned about the file, the engine is
  // down, slow or broken. The file waits and is tried again with a growing
  // gap for up to 24 hours (issue #384), instead of BullMQ's five attempts
  // within fifteen seconds that used to leave it pending for ever.
  if (text === null && firstError !== null) {
    return waitForEngine(context, firstError, mergeAttempts(null, [localInfo, ...attempted]));
  }

  if (text === null) {
    logger.info('PDF has no extractable text layer', {
      attachmentId: attachment.id,
      enginesTried: extractors.length,
    });
    return {
      textStatus: 'FAILED',
      textExtractionError: 'No extractable text layer',
      textErrorCode: 'noTextLayer' satisfies AttachmentTextErrorCode,
      // Even a total failure knows the page count and the title: they come
      // from the file, not from an engine.
      textMetadata: toJsonColumn(mergeAttempts(null, [localInfo, ...attempted])),
      textTruncated: false,
    };
  }

  return readyUpdate(
    { text, pageStarts, truncated },
    mergeAttempts(winner, [localInfo, ...attempted]),
    attachment.id,
    logger,
  );
}

/**
 * The row of a PDF whose engines all failed (issue #384): still `PENDING`,
 * with the wait recorded and the next attempt scheduled for the
 * `retry-waiting-attachments` sweep; `FAILED` with `extractorUnavailable`
 * once it has waited 24 hours, which the file bar offers to try again.
 */
async function waitForEngine(
  context: EngineContext,
  error: unknown,
  metadata: DocumentTextMetadata | null,
): Promise<Prisma.AttachmentUpdateInput> {
  const { attachment, logger } = context;
  const now = new Date();
  const since = attachment.textWaitingSince ?? now;
  const retryAt = nextExtractionRetry(since, now);
  const detail = error instanceof Error ? error.message : String(error);
  if (retryAt === null) {
    // Counted on the open outage, which the sweep reports to the admins.
    await context.dependencies.prisma.extractionOutage.updateMany({
      where: { endedAt: null },
      data: { givenUp: { increment: 1 } },
    });
    logger.warn('PDF given up after waiting 24 hours for a text engine', {
      attachmentId: attachment.id,
      error: detail,
    });
    return {
      textStatus: 'FAILED',
      textExtractionError: `No text engine answered for 24 hours: ${detail}`.slice(0, 1_000),
      textErrorCode: 'extractorUnavailable' satisfies AttachmentTextErrorCode,
      textMetadata: toJsonColumn(metadata),
      textTruncated: false,
      textWaitingSince: null,
      textRetryAt: null,
    };
  }
  logger.warn('PDF waits for a text engine', {
    attachmentId: attachment.id,
    waitingSince: since.toISOString(),
    retryAt: retryAt.toISOString(),
    error: detail,
  });
  return {
    textStatus: 'PENDING',
    textExtractionError: detail.slice(0, 1_000),
    textErrorCode: null,
    textWaitingSince: since,
    textRetryAt: retryAt,
  };
}

/** One `ai_run` row for a call of the paid hosted engine (issue #384). */
async function recordExtractionRun(
  context: EngineContext,
  usage: AiUsage,
  billing: RunBilling | null,
): Promise<void> {
  const record =
    context.dependencies.recordRun ??
    createImageRunRecorder({ prisma: context.dependencies.prisma, logger: context.logger });
  const finishedAt = new Date();
  await record({
    kind: 'EXTRACTION',
    workspaceId: context.attachment.workspaceId,
    documentId: context.attachment.documentId,
    userId: context.attachment.createdById,
    // The file, not its text: the run list names what was read.
    prompt: context.attachment.filename,
    provider: usage.provider,
    model: usage.model,
    usage,
    billing,
    status: 'COMPLETED',
    errorCode: null,
    diagnosis: null,
    startedAt: new Date(finishedAt.getTime() - usage.durationMs),
    finishedAt,
    correlationId: context.payload.correlationId,
  });
}

/**
 * The office formats, through the one local converter (issue #38).
 *
 * No chain and no metadata reader beside it: the converter is the only engine
 * that reads these formats, and what it can say about the document it says in
 * the conversion. A document it refuses is refused for a reason that names the
 * document, so that answer is written to the row rather than retried.
 */
async function extractFromOffice(context: EngineContext): Promise<ExtractionOutcome> {
  const { dependencies, attachment, settings, payload, logger } = context;

  if (!settings['ai.officeExtractionEnabled']) {
    await dependencies.prisma.attachment.update({
      where: { id: attachment.id },
      data: {
        textStatus: 'FAILED',
        textExtractionError: 'Office text extraction is switched off',
        textErrorCode: 'officeDisabled' satisfies AttachmentTextErrorCode,
        textTruncated: false,
      },
    });
    logger.info('Attachment text extraction unavailable', { attachmentId: attachment.id });
    return 'unavailable';
  }

  if (attachment.byteSize > settings['ai.officeMaxBytes']) {
    logger.info('Skipping attachment text extraction: document too large', {
      attachmentId: attachment.id,
      byteSize: attachment.byteSize,
    });
    return {
      textStatus: 'FAILED',
      textExtractionError: `Document exceeds the configured size limit (${attachment.byteSize} > ${settings['ai.officeMaxBytes']} bytes)`,
      textErrorCode: 'tooLarge' satisfies AttachmentTextErrorCode,
      textTruncated: false,
    };
  }

  const data = await readAttachment(context);

  let result;
  try {
    result = await dependencies.officeExtractor.extract({
      data,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      correlationId: payload.correlationId,
    });
  } catch (error) {
    // Only a refusal about this document is settled. A broken binding or an
    // out-of-memory is not, and rethrowing it is what makes BullMQ retry.
    if (!(error instanceof OfficeExtractionRefused)) throw error;
    return {
      textStatus: 'FAILED',
      textExtractionError: error.message,
      // The converter's own code, when it is one a reader has words for.
      textErrorCode: isAttachmentTextErrorCode(error.code) ? error.code : null,
      textTruncated: false,
    };
  }

  if (result.text === null) {
    logger.info('Document converted to no text at all', { attachmentId: attachment.id });
    return {
      textStatus: 'FAILED',
      textExtractionError: 'The document converted to no text',
      textErrorCode: 'empty' satisfies AttachmentTextErrorCode,
      textMetadata: toJsonColumn(result.metadata),
      textTruncated: false,
    };
  }

  // No pages: nothing in an office file says where it would break (ADR-101).
  return readyUpdate(
    { text: result.text, pageStarts: null },
    result.metadata,
    attachment.id,
    logger,
  );
}

/** The one successful write, shared so the cap and the log cannot diverge. */
function readyUpdate(
  extracted: {
    text: string;
    pageStarts: readonly number[] | null | undefined;
    /** The engine itself stopped before the end of the document (issue #384). */
    truncated?: boolean;
  },
  metadata: DocumentTextMetadata | null,
  attachmentId: string,
  logger: JobContext<typeof QUEUE_NAMES.attachmentText>['logger'],
): Prisma.AttachmentUpdateInput {
  const { text } = extracted;
  // Cut silently until now (issue #2): `textTruncated` is what lets the UI
  // say so instead of a long scan looking like a complete result.
  const truncated = text.length > ATTACHMENT_TEXT_MAX_CHARS || extracted.truncated === true;
  logger.info('Attachment text extracted', {
    attachmentId,
    length: text.length,
    truncated,
    extractor: metadata?.extractor,
    ocrUsed: metadata?.ocrUsed,
    pageCount: metadata?.pageCount,
  });
  return {
    textStatus: 'READY',
    extractedText: text.slice(0, ATTACHMENT_TEXT_MAX_CHARS),
    textExtractedAt: new Date(),
    textExtractionError: null,
    textErrorCode: null,
    textMetadata: toJsonColumn(metadata),
    textTruncated: truncated,
    // Written with the text it describes, every time, so a re-extraction never
    // leaves the page starts of an earlier text behind.
    textPageStarts: keptPageStarts(extracted.pageStarts, ATTACHMENT_TEXT_MAX_CHARS),
  };
}

/** What the chain of engines learned, whether or not any of them produced text. */
interface ExtractorChainResult {
  text: string | null;
  /** Where the winning engine's pages begin in `text`. */
  pageStarts: readonly number[] | null;
  /** The winning engine stopped before the end of the document (issue #384). */
  truncated: boolean;
  /** Metadata of the engine that produced the text, `null` when none did. */
  winner: DocumentTextMetadata | null;
  /** Metadata of the engines that ran but found nothing. */
  attempted: (DocumentTextMetadata | null)[];
  /** The first thrown error, kept so an all-failed run ends as a retry. */
  firstError: unknown;
}

/**
 * Runs the engines in order and stops at the first one that produces text.
 *
 * A null `text` means "this engine found nothing", which is a routine outcome
 * for a scan hitting a text-only engine, so the next one in the chain is tried
 * before giving up. Metadata is collected from every attempt, not only the
 * winning one: the sources see different things, so an attempt that produced no
 * text can still be the only source of part of the answer.
 */
async function runExtractorChain(
  extractors: readonly PdfEngine[],
  input: { data: Buffer; filename: string; correlationId: string },
  logger: JobContext<typeof QUEUE_NAMES.attachmentText>['logger'],
  attachmentId: string,
  recordUsage: (usage: AiUsage, billing: RunBilling | null) => Promise<void>,
): Promise<ExtractorChainResult> {
  const attempted: (DocumentTextMetadata | null)[] = [];
  let firstError: unknown = null;

  for (const candidate of extractors) {
    let result;
    try {
      result = await candidate.extract(input);
    } catch (error) {
      // A broken engine must not take the chain down with it: a hosted call
      // that times out on a long document is exactly when the local one
      // should get its turn. The error is kept so that a run in which every
      // engine failed still ends as a retry rather than as "no text layer".
      firstError ??= error;
      logger.warn('PDF extraction engine failed, trying the next one', {
        attachmentId,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    // Paid for whether or not it found anything.
    if (result.usage !== undefined && result.usage !== null) {
      await recordUsage(result.usage, candidate.paidBy?.() ?? null);
    }
    if (result.text !== null) {
      return {
        text: result.text,
        winner: result.metadata,
        pageStarts: result.pageStarts ?? null,
        truncated: result.truncated === true,
        attempted,
        firstError,
      };
    }
    attempted.push(result.metadata);
  }

  return { text: null, winner: null, pageStarts: null, truncated: false, attempted, firstError };
}

/**
 * Prisma needs a sentinel rather than `null` for a Json column. `DbNull` is the
 * one that writes SQL NULL, i.e. "nothing was reported", as opposed to
 * `JsonNull`, which would store the JSON value `null`.
 */
function toJsonColumn(
  metadata: DocumentTextMetadata | null,
): Prisma.InputJsonObject | typeof Prisma.DbNull {
  return metadata === null ? Prisma.DbNull : (metadata as unknown as Prisma.InputJsonObject);
}

/** First non-null attempt wins; the rest fill its gaps. */
function mergeAttempts(
  winner: DocumentTextMetadata | null,
  attempted: readonly (DocumentTextMetadata | null)[],
): DocumentTextMetadata | null {
  if (winner !== null) return mergeDocumentTextMetadata(winner, attempted);
  const [first, ...rest] = attempted.filter(
    (entry): entry is DocumentTextMetadata => entry !== null,
  );
  return first === undefined ? null : mergeDocumentTextMetadata(first, rest);
}
