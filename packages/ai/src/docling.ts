import { z } from 'zod';

import { type Logger } from '@exocortex/logger';

import { type DoclingLayout, doclingLayoutSchema, locateDoclingPages } from './docling-pages';
import {
  type DocumentTextExtraction,
  type DocumentTextExtractor,
  EMPTY_METADATA,
} from './pdf-text';
import { AiProviderError } from './provider';

/**
 * Fixed conversion options.
 *
 * docling-serve caches one pipeline per distinct option set, and building a
 * pipeline costs ~18 s. Varying these per request would pay that cost again for
 * every variant, so the option set is deliberately a constant rather than
 * something the settings table can tune.
 *
 * `do_ocr: true` with `force_ocr: false` is the hybrid mode: an existing text
 * layer is used as-is and only bitmap regions go through OCR. Forcing OCR was
 * measured to be strictly worse on a text-layer PDF (7 549 vs 9 278 characters
 * on the same three pages), so there is no reason to expose it.
 */
const CONVERSION_OPTIONS = {
  // Markdown keeps tables and headings intact, which matters more for the
  // reading AI than raw text does. This is an interchange format for a derived
  // cache, not collaborative state (ADR-007).
  to_formats: ['md', 'json'],
  do_ocr: true,
  force_ocr: false,
  table_mode: 'accurate',
  // Images become a placeholder rather than an inline base64 blob; the vision
  // preprocessor is the path for describing pictures.
  image_export_mode: 'placeholder',
  do_table_structure: true,
  abort_on_error: false,
} as const;

/**
 * The subset of docling-serve's `ConvertDocumentResponse` this extractor reads.
 *
 * Verified against docling-serve 1.29.0 (`GET /openapi.json`) and against real
 * conversions on 2026-08-06. Unknown keys are dropped by zod, so a newer server
 * adding fields cannot break the parse; `json_content` is matched loosely for
 * the same reason, since a `DoclingDocument` is large and its shape is owned by
 * the docling schema (1.10.0 at the time of writing), not by us.
 */
const doclingResponseSchema = z.object({
  status: z.enum(['pending', 'started', 'failure', 'success', 'partial_success', 'skipped']),
  document: z.object({
    md_content: z.string().nullable().default(null),
    // Read by `doclingLayoutSchema` on its own, so a layout this cannot place
    // pages in costs the page starts and never the text.
    json_content: z.unknown().default(null),
  }),
  errors: z
    .array(z.object({ error_message: z.string().default(''), category: z.string().default('') }))
    .default([]),
  confidence: z
    .object({
      mean_score: z.number().nullable().default(null),
      ocr_score: z.number().nullable().default(null),
    })
    .nullable()
    .default(null),
});

type DoclingResponse = z.infer<typeof doclingResponseSchema>;

/**
 * Maps the layout facts docling reports onto the attachment metadata shape.
 *
 * Nearly every field is optional on the wire, which is why this reads as a wall
 * of fallbacks: a document without tables reports no `tables` key at all, and
 * that is "none", not "unknown".
 */
function toExtractionMetadata(
  payload: DoclingResponse,
  document: DoclingLayout | null,
): DocumentTextExtraction['metadata'] {
  return {
    ...EMPTY_METADATA,
    extractor: 'docling',
    pageCount: document?.pages === null ? null : Object.keys(document?.pages ?? {}).length,
    // An absent list is "none" on the wire, which the schema's default says.
    tableCount: document === null ? null : document.tables.length,
    pictureCount: document === null ? null : document.pictures.length,
    confidence: payload.confidence?.mean_score ?? null,
    // `ocr_score` stays null when the pipeline never ran OCR, which is
    // exactly the signal for "this document had a usable text layer".
    ocrUsed: payload.confidence === null ? null : payload.confidence.ocr_score !== null,
  };
}

export interface DoclingPdfExtractorOptions {
  /** Base URL of docling-serve, e.g. `http://127.0.0.1:5010`. No trailing slash. */
  baseUrl: string;
  logger: Logger;
}

/**
 * PDF text extraction through a local docling-serve instance.
 *
 * The reason this exists next to `createOpenRouterPdfExtractor` is OCR: the
 * OpenRouter `pdf-text` engine returns an empty document for a scan, which the
 * attachment-text processor can only record as a failure. Docling reads the
 * same scan (measured: 0 characters without OCR, 8 378 characters with it).
 *
 * Conversion is CPU-bound and slow: roughly 1.5 s per page plus a one-off
 * pipeline warm-up, so a 33-page document took 50 s on eight cores. The
 * `attachment-text` queue runs with concurrency 1, so a long conversion delays
 * only other PDF extractions. It goes through the task API rather than the
 * synchronous route, which gives up after two minutes (see `convert`).
 */
export function createDoclingPdfExtractor(
  options: DoclingPdfExtractorOptions,
): DocumentTextExtractor {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');

  return {
    async extract(input): Promise<DocumentTextExtraction> {
      const controller = new AbortController();
      // Generous by default because the work is per-page, not per-request.
      const timeoutMs = input.timeoutMs ?? 900_000;
      const timeout = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const payload = await convert({
          baseUrl,
          body: {
            options: {
              ...CONVERSION_OPTIONS,
              // Let the server give up before the client does, so a runaway
              // document is reported as a failure instead of an aborted socket.
              document_timeout: Math.floor((timeoutMs / 1_000) * 0.9),
            },
            sources: [
              {
                kind: 'file',
                filename: input.filename,
                base64_string: Buffer.from(input.data).toString('base64'),
              },
            ],
          },
          signal: controller.signal,
          logger: options.logger,
          correlationId: input.correlationId,
        });

        // A malformed or unreadable file comes back with `status: 'failure'`
        // and a populated `errors` array (verified with a non-PDF payload).
        // That will not change on retry, so it is reported as "no extractable
        // content" rather than raised as a provider error.
        if (payload.status === 'failure' || payload.status === 'skipped') {
          options.logger.info('Docling could not convert the document', {
            correlationId: input.correlationId,
            status: payload.status,
            reason: payload.errors[0]?.error_message ?? 'unknown',
          });
          return { text: null, metadata: null };
        }

        const layout = doclingLayoutSchema.safeParse(payload.document.json_content);
        const document = layout.success ? layout.data : null;
        const metadata = toExtractionMetadata(payload, document);
        const text = payload.document.md_content ?? '';
        // Layout facts are worth keeping even for a document that yielded no
        // text: "three pages, no content" is a real answer.
        if (text.trim().length === 0) return { text: null, metadata };
        return {
          text,
          metadata,
          pageStarts: document === null ? null : locateDoclingPages(text, document),
        };
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/** Seconds one status poll asks the server to hold the request open for a finished task. */
const POLL_WAIT_SECONDS = 30;

/** The part of docling-serve's `TaskStatusResponse` this reads. */
const doclingTaskSchema = z.object({
  task_id: z.string(),
  task_status: z.enum(['pending', 'started', 'failure', 'success', 'partial_success', 'skipped']),
  error_message: z.string().nullable().optional(),
});

async function doclingJson(
  response: Response,
  what: string,
  logger: Logger,
  correlationId: string,
): Promise<unknown> {
  if (!response.ok) {
    const detail = await response.text();
    logger.error('Docling conversion request failed', undefined, {
      status: response.status,
      step: what,
      correlationId,
    });
    throw new AiProviderError(
      'ai_provider_unavailable',
      `Docling responded with ${response.status}: ${detail.slice(0, 200)}`,
    );
  }
  return response.json();
}

/**
 * One conversion through docling-serve's task API (issue #378).
 *
 * The synchronous `/v1/convert/source` holds the request open for at most
 * `DOCLING_SERVE_MAX_SYNC_WAIT` (120 s in the image) and then answers 504,
 * whatever `document_timeout` says. A 55-page PDF on a busy host needed more,
 * so it fell through to the OpenRouter engine and lost its page boundaries.
 * The task API has no such ceiling: the conversion is queued, its status is
 * polled with a server-side wait, and the result fetched once it is done. The
 * only deadline left is the caller's own abort signal.
 */
async function convert(request: {
  baseUrl: string;
  body: unknown;
  signal: AbortSignal;
  logger: Logger;
  correlationId: string;
}): Promise<DoclingResponse> {
  const { baseUrl, signal, logger, correlationId } = request;
  const started = await fetch(`${baseUrl}/v1/convert/source/async`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request.body),
    signal,
  });
  let task = parseTask(await doclingJson(started, 'start', logger, correlationId));
  while (task.task_status === 'pending' || task.task_status === 'started') {
    const polled = await fetch(
      `${baseUrl}/v1/status/poll/${encodeURIComponent(task.task_id)}?wait=${POLL_WAIT_SECONDS}`,
      { signal },
    );
    task = parseTask(await doclingJson(polled, 'poll', logger, correlationId));
  }
  const result = await fetch(`${baseUrl}/v1/result/${encodeURIComponent(task.task_id)}`, {
    signal,
  });
  const body = await doclingJson(result, 'result', logger, correlationId);
  const parsed = doclingResponseSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  // A task that failed before it produced a document answers with its failure
  // alone; that is the same "could not convert" as a document-level failure.
  if (task.task_status === 'failure' || task.task_status === 'skipped') {
    return {
      status: task.task_status,
      document: { md_content: null, json_content: null },
      errors: [{ error_message: task.error_message ?? 'unknown', category: '' }],
      confidence: null,
    };
  }
  throw new AiProviderError(
    'ai_provider_unavailable',
    `Docling returned an unexpected response shape: ${parsed.error.message.slice(0, 200)}`,
  );
}

function parseTask(body: unknown): z.infer<typeof doclingTaskSchema> {
  const parsed = doclingTaskSchema.safeParse(body);
  if (!parsed.success) {
    throw new AiProviderError(
      'ai_provider_unavailable',
      `Docling returned an unexpected task shape: ${parsed.error.message.slice(0, 200)}`,
    );
  }
  return parsed.data;
}

/** Null when no docling-serve URL is configured (same seam as createPdfTextExtractor). */
export function createOptionalDoclingPdfExtractor(options: {
  baseUrl: string | undefined;
  logger: Logger;
}): DocumentTextExtractor | null {
  if (options.baseUrl === undefined || options.baseUrl.length === 0) return null;
  return createDoclingPdfExtractor({ baseUrl: options.baseUrl, logger: options.logger });
}
