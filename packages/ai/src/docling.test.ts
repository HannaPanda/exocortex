import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDoclingPdfExtractor } from './docling';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: () => logger,
} as unknown as Parameters<typeof createDoclingPdfExtractor>[0]['logger'];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const task = (status: string, extra: Record<string, unknown> = {}) => ({
  task_id: 'task-1',
  task_type: 'convert',
  task_status: status,
  ...extra,
});

/** Two pages, each opened by an item of its own. */
const converted = {
  status: 'success',
  document: {
    md_content: 'Erste Seite beginnt hier mit Text.\n\nZweite Seite beginnt hier mit Text.',
    json_content: {
      body: { children: [{ $ref: '#/texts/0' }, { $ref: '#/texts/1' }] },
      texts: [
        { text: 'Erste Seite beginnt hier mit Text.', prov: [{ page_no: 1, charspan: [0, 34] }] },
        { text: 'Zweite Seite beginnt hier mit Text.', prov: [{ page_no: 2, charspan: [0, 35] }] },
      ],
      pages: { '1': {}, '2': {} },
    },
  },
  errors: [],
  confidence: null,
};

const input = { data: Buffer.from('%PDF-1.7'), filename: 'lang.pdf', correlationId: 'c' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createDoclingPdfExtractor (issue #378)', () => {
  it('converts through the task API, polling until the task is done', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(task('pending')))
      .mockResolvedValueOnce(json(task('started')))
      .mockResolvedValueOnce(json(task('success')))
      .mockResolvedValueOnce(json(converted));
    vi.stubGlobal('fetch', fetchMock);

    const result = await createDoclingPdfExtractor({
      baseUrl: 'http://docling/',
      logger,
    }).extract(input);

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    // Never the synchronous route: it answers 504 after two minutes.
    expect(urls).toEqual([
      'http://docling/v1/convert/source/async',
      'http://docling/v1/status/poll/task-1?wait=30',
      'http://docling/v1/status/poll/task-1?wait=30',
      'http://docling/v1/result/task-1',
    ]);
    expect(result.text).toBe(converted.document.md_content);
    expect(result.pageStarts).toEqual([0, 36]);
    expect(result.metadata?.pageCount).toBe(2);
  });

  it('reports a task that failed without a document as no text, not as a provider error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(json(task('failure', { error_message: 'not a PDF' })))
        .mockResolvedValueOnce(
          json({ kind: 'TaskFailureResult', failure: { message: 'not a PDF' } }),
        ),
    );
    const result = await createDoclingPdfExtractor({
      baseUrl: 'http://docling',
      logger,
    }).extract(input);
    expect(result).toEqual({ text: null, metadata: null });
  });

  it('throws when the server refuses, so the next engine gets its turn', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValueOnce(json({ detail: 'busy' }, 503)),
    );
    await expect(
      createDoclingPdfExtractor({ baseUrl: 'http://docling', logger }).extract(input),
    ).rejects.toThrow(/Docling responded with 503/);
  });
});
