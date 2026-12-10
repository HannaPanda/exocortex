import { type APIRequestContext, expect, test } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { apiSignIn, createSignedInContext, requireSeedCredentials } from '../support/fixtures';

/**
 * How many PDFs the "import" uploads, and how many pages each has. Six of
 * four by default: past the three front slots, and a few minutes of Docling.
 * `E2E_BULK_EXTRACTION_FILES=30 E2E_BULK_EXTRACTION_PAGES=8` is the one-off
 * load test of issue #272.
 */
const FILES = Number(process.env.E2E_BULK_EXTRACTION_FILES ?? '6');
const PAGES = Number(process.env.E2E_BULK_EXTRACTION_PAGES ?? '4');

/** Docling reads about 1.5 s per page on this host; generous on top. */
const ALL_READ_MS = Math.max(300_000, FILES * PAGES * 6_000);

let johannaApi: APIRequestContext;
let stefanApi: APIRequestContext;
let origin: string;

test.beforeAll(async ({ playwright, baseURL }) => {
  requireSeedCredentials();
  origin = baseURL as string;
  johannaApi = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  stefanApi = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  await apiSignIn(johannaApi, 'johanna', origin);
  await apiSignIn(stefanApi, 'stefan', origin);
});

test.afterAll(async () => {
  await johannaApi.dispose();
  await stefanApi.dispose();
});

/** A PDF with `pages` pages of plain text, built by hand so no library is needed. */
function textPdf(label: string, pages: number): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 font; then a page and its content stream per page.
  for (let index = 0; index < pages; index += 1) {
    const lines = Array.from(
      { length: 30 },
      (_, line) =>
        `(${label} Seite ${index + 1} Zeile ${line + 1}: Massenimport, eine Datei nach der anderen.) Tj T*`,
    ).join('\n');
    const stream = `BT /F1 10 Tf 14 TL 50 790 Td\n${lines}\nET`;
    const pageId = 4 + index * 2;
    pageIds.push(pageId);
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] =
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] ` + `/Count ${pages} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body);
    body += `${id} 0 obj\n${objects[id] ?? ''}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function workspaceWithPage(api: APIRequestContext, label: string) {
  const created = await api.post(`${origin}/api/workspaces`, {
    data: { name: `${label} ${Date.now().toString(36)}` },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(201);
  const workspaceId = ((await created.json()) as { id: string }).id;
  recordWorkspace(workspaceId);
  const page = await api.post(`${origin}/api/workspaces/${workspaceId}/documents`, {
    data: { title: 'PDFs', type: 'PAGE' },
    headers: { origin },
  });
  expect(page.status(), await page.text()).toBe(201);
  return { workspaceId, documentId: ((await page.json()) as { id: string }).id };
}

async function upload(
  api: APIRequestContext,
  target: { workspaceId: string; documentId: string },
  name: string,
): Promise<string> {
  const response = await api.post(`${origin}/api/workspaces/${target.workspaceId}/attachments`, {
    multipart: {
      file: { name, mimeType: 'application/pdf', buffer: textPdf(name, PAGES) },
      documentId: target.documentId,
    },
    headers: { origin },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { attachment: { id: string } }).attachment.id;
}

async function status(api: APIRequestContext, attachmentId: string): Promise<string> {
  const response = await api.get(`${origin}/api/attachments/${attachmentId}/text/info`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { status: string }).status;
}

interface Extraction {
  queued: number;
  waiting: number;
  readLastHour: number;
}

async function extraction(api: APIRequestContext, workspaceId: string): Promise<Extraction> {
  const response = await api.get(`${origin}/api/workspaces/${workspaceId}/overview`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { textExtraction: Extraction }).textExtraction;
}

/**
 * That a bulk import is read behind everybody else's single uploads (issue
 * #272, ADR-114): one account uploads a batch, a second account then uploads
 * one PDF, and that one is read while the batch is still waiting. On the way
 * the batch's progress is on the workspace overview, in the API and on the
 * screen, and it is gone once everything is read.
 */
test.describe('bulk text extraction', () => {
  test.setTimeout(ALL_READ_MS + 120_000);

  test('reads a single upload before the rest of a batch, and shows the batch’s progress', async ({
    browser,
    baseURL,
  }) => {
    const batch = await workspaceWithPage(stefanApi, 'Massenimport');
    const batchIds: string[] = [];
    for (let index = 0; index < FILES; index += 1) {
      batchIds.push(await upload(stefanApi, batch, `import-${index + 1}.pdf`));
    }

    const single = await workspaceWithPage(johannaApi, 'Einzelupload');
    const singleId = await upload(johannaApi, single, 'einzeln.pdf');

    const during = await extraction(stefanApi, batch.workspaceId);
    expect(during.queued).toBeGreaterThan(0);

    const { context, page } = await createSignedInContext(browser, 'stefan', baseURL as string);
    try {
      await page.goto(`/arbeitsbereich/${batch.workspaceId}`);
      await expect(page.getByTestId('overview-text-extraction')).toContainText('Texterkennung');

      await expect
        .poll(() => status(johannaApi, singleId), { timeout: ALL_READ_MS, intervals: [2_000] })
        .toBe('ready');
      const batchStatuses = await Promise.all(batchIds.map((id) => status(stefanApi, id)));
      // The single upload overtook the batch: some of it is still to be read.
      expect(batchStatuses.filter((value) => value === 'pending').length).toBeGreaterThan(0);

      await expect
        .poll(
          async () => {
            const statuses = await Promise.all(batchIds.map((id) => status(stefanApi, id)));
            return statuses.every((value) => value === 'ready');
          },
          { timeout: ALL_READ_MS, intervals: [5_000] },
        )
        .toBe(true);
      const after = await extraction(stefanApi, batch.workspaceId);
      expect(after).toMatchObject({ queued: 0, waiting: 0 });
      expect(after.readLastHour).toBe(FILES);
      await page.reload();
      await expect(page.getByTestId('overview-arrange')).toBeVisible();
      await expect(page.getByTestId('overview-text-extraction')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
