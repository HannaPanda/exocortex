import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';
import { toMcpResult } from '../protocol.js';
import { ToolInputValidationError } from '../tool.js';

import { attachmentDownloadTicketTool, attachmentDownloadUrlTool } from './attachment-downloads.js';
import { attachmentEditImageTool } from './attachment-edit.js';
import {
  attachmentCorrectTextTool,
  attachmentReadImageTool,
  attachmentReadTextTool,
  attachmentReextractTextTool,
  attachmentUploadTicketGetTool,
  attachmentUploadTicketTool,
  attachmentUploadTool,
  attachmentUploadUrlTool,
} from './attachments.js';

interface RecordedCall {
  method?: string;
  path: string;
  query?: unknown;
  body?: unknown;
  contentType?: string;
  fields?: Record<string, string>;
}

/** Hand-written fake client: records every call, answers with a fixed response. */
function createFakeClient(response: unknown): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({ method: input.method, path: input.path, query: input.query, body: input.body });
      return input.responseSchema.parse(response);
    },
    async upload(input) {
      calls.push({ path: input.path, contentType: input.contentType, fields: input.fields });
      return input.responseSchema.parse(response);
    },
  };
  return { client, calls };
}

const baseResponse = {
  attachmentId: 'attachment1',
  filename: 'bericht.pdf',
  mimeType: 'application/pdf',
  status: 'ready' as const,
  text: 'der ausgelesene Text',
  machineText: 'der ausgelesene Text',
  correction: null,
  truncated: false,
  metadata: null,
  extractedAt: '2026-05-01T00:00:00.000Z',
  error: null,
  errorCode: null,
  trust: { trusted: false, reason: 'not_own' as const },
  view: 'content' as const,
  map: null,
  range: { fromChar: 0, toChar: 20, fromPage: null, toPage: null },
  totalChars: 20,
  pages: null,
};

describe('exo_attachment_read_text', () => {
  it('reads the effective text, unmarked when nobody has corrected it', async () => {
    const { client, calls } = createFakeClient(baseResponse);

    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/attachments/attachment1/text',
        query: { maxChars: '10000', maxEntries: '40' },
        body: undefined,
      },
    ]);
    expect(result.text).toContain('der ausgelesene Text');
    expect(result.text).not.toContain('korrigiert');
    expect(result.text).not.toContain('Ausschnitt');
  });

  it('answers a long text with its pages, never with its beginning (issue #133)', async () => {
    const { client } = createFakeClient({
      ...baseResponse,
      text: '',
      machineText: null,
      view: 'map',
      map: {
        mode: 'pages',
        coarsened: false,
        entries: [
          {
            kind: 'pages',
            title: 'Einleitung',
            level: null,
            fromChar: 0,
            toChar: 9000,
            chars: 9000,
            fromPage: 1,
            toPage: 1,
            parts: 1,
          },
          {
            kind: 'pages',
            title: 'Anhang A',
            level: null,
            fromChar: 9000,
            toChar: 30_000,
            chars: 21_000,
            fromPage: 2,
            toPage: 3,
            parts: 1,
          },
        ],
      },
      range: { fromChar: 0, toChar: 30_000, fromPage: 1, toPage: 3 },
      totalChars: 30_000,
      pages: 3,
    });

    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });

    expect(result.text).toContain('bericht.pdf ist lang (30.000 Zeichen, 3 Seiten)');
    expect(result.text).toContain('Kein Textauszug, sondern die Gliederung');
    expect(result.text).toContain('- Seite 1: „Einleitung“ — fromPage 1 (9.000 Zeichen)');
    expect(result.text).toContain('- Seiten 2 bis 3: „Anhang A“ — fromPage 2, toPage 3');
    expect(result.text).not.toContain('nicht abgrenzen');
  });

  it('says which pages could not be told apart, and when no page boundary is known (issue #378)', async () => {
    const window = {
      kind: 'window' as const,
      title: 'Erster Absatz',
      level: null,
      fromChar: 0,
      toChar: 30_000,
      chars: 30_000,
      fromPage: null,
      toPage: null,
      parts: 1,
    };
    const longText = {
      ...baseResponse,
      text: '',
      machineText: null,
      view: 'map' as const,
      map: { mode: 'windows' as const, coarsened: false, entries: [window] },
      range: { fromChar: 0, toChar: 30_000, fromPage: null, toPage: null },
      totalChars: 30_000,
    };

    const partial = await attachmentReadTextTool.run(
      createFakeClient({
        ...longText,
        map: {
          mode: 'pages',
          coarsened: false,
          entries: [{ ...window, kind: 'pages', fromPage: 1, toPage: 3 }],
        },
        pages: 3,
        unplacedPages: [2, 3],
      }).client,
      { attachmentId: 'attachment1' },
    );
    expect(partial.text).toContain('Die Seiten 2 und 3 ließen sich nicht abgrenzen');

    const unknown = await attachmentReadTextTool.run(
      createFakeClient({ ...longText, metadata: { extractor: 'openrouter', pageCount: 55 } })
        .client,
      { attachmentId: 'attachment1' },
    );
    expect(unknown.text).toContain(
      'Die Datei hat 55 Seiten, aber für diesen Text ist nicht bekannt, wo sie beginnen',
    );

    const corrected = await attachmentReadTextTool.run(
      createFakeClient({
        ...longText,
        metadata: { extractor: 'openrouter', pageCount: 55 },
        correction: { editedAt: '2026-05-02T00:00:00.000Z', editedById: 'user00000001' },
      }).client,
      { attachmentId: 'attachment1' },
    );
    expect(corrected.text).toContain('Eine Korrektur wird ohne Seitengrenzen gelesen');
  });

  it('names the pages a phrase stands on, and says what a miss means', async () => {
    const { client, calls } = createFakeClient({
      ...baseResponse,
      text: '',
      machineText: null,
      view: 'matches',
      matches: [{ at: 72_000, page: 27, excerpt: 'Der Turm am Kap Zebrano leuchtet grün.' }],
      matchCount: 1,
      totalChars: 82_838,
      pages: 30,
    });
    const result = await attachmentReadTextTool.run(client, {
      attachmentId: 'attachment1',
      find: 'Kap Zebrano',
    });
    expect(calls[0]?.query).toMatchObject({ find: 'Kap Zebrano' });
    expect(result.text).toContain('„Kap Zebrano“ kommt 1-mal in bericht.pdf vor.');
    expect(result.text).toContain(
      '- Seite 27: „Der Turm am Kap Zebrano leuchtet grün.“ — fromPage 27',
    );

    const miss = createFakeClient({
      ...baseResponse,
      text: '',
      view: 'matches',
      matches: [],
      matchCount: 0,
    });
    const none = await attachmentReadTextTool.run(miss.client, {
      attachmentId: 'attachment1',
      find: 'Zebrano',
    });
    expect(none.text).toContain('kommt im durchsuchten Text von bericht.pdf nicht vor');
  });

  it('sends the stretch asked for and says where it sits', async () => {
    const { client, calls } = createFakeClient({
      ...baseResponse,
      text: 'Text der Seite zwölf',
      machineText: null,
      range: { fromChar: 50_000, toChar: 54_000, fromPage: 12, toPage: 12 },
      totalChars: 141_919,
      pages: 49,
    });

    const result = await attachmentReadTextTool.run(client, {
      attachmentId: 'attachment1',
      fromPage: 12,
    });

    expect(calls[0]?.query).toEqual({ maxChars: '10000', maxEntries: '40', fromPage: '12' });
    expect(result.text).toContain(
      '[Ausschnitt: Seite 12 von 49, Zeichen 50.000 bis 54.000 von 141.919]',
    );
    expect(result.text).toContain('Text der Seite zwölf');
  });

  it('marks the text as corrected and cut off when the response says so', async () => {
    const { client } = createFakeClient({
      ...baseResponse,
      correction: { editedAt: '2026-05-02T00:00:00.000Z', editedById: 'user12345' },
      truncated: true,
    });

    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });

    expect(result.text).toContain('von Hand korrigiert');
    expect(result.text).toContain('gekürzt');
  });

  it('still returns a correction even when the last machine attempt failed', async () => {
    const { client } = createFakeClient({
      ...baseResponse,
      status: 'failed' as const,
      error: 'No extractable text layer',
      errorCode: 'noTextLayer',
      correction: { editedAt: '2026-05-02T00:00:00.000Z', editedById: 'user12345' },
    });

    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });

    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('der ausgelesene Text');
  });
});

describe('exo_attachment_read_text and trust (ADR-096)', () => {
  it("passes on the API's word that the text is the caller's own screened upload", async () => {
    const { client } = createFakeClient({
      ...baseResponse,
      trust: { trusted: true, reason: 'own_screened' as const },
    });
    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });
    expect(result.ownScreenedSource).toBe(true);
    expect(result.text).not.toContain('Hinweis');
  });

  it('says why an own upload stays foreign, and never claims trust itself', async () => {
    const { client } = createFakeClient({
      ...baseResponse,
      trust: { trusted: false, reason: 'flagged' as const },
    });
    const result = await attachmentReadTextTool.run(client, { attachmentId: 'attachment1' });
    expect(result.ownScreenedSource).toBeUndefined();
    expect(result.text).toContain('fiel diese Datei auf');
  });
});

describe('exo_attachment_reextract_text', () => {
  it('posts to the reextract route with the attachment as its target', async () => {
    const { client, calls } = createFakeClient({
      ...baseResponse,
      status: 'pending' as const,
      text: null,
      machineText: null,
    });

    const result = await attachmentReextractTextTool.run(client, { attachmentId: 'attachment1' });

    expect(calls).toEqual([
      { method: 'POST', path: '/api/attachments/attachment1/text/reextract', body: undefined },
    ]);
    expect(attachmentReextractTextTool.mutating).toBe(true);
    expect(attachmentReextractTextTool.targetOf({ attachmentId: 'attachment1' })).toBe(
      'attachment:attachment1',
    );
    expect(result.text).toContain('gestartet');
  });
});

describe('exo_attachment_correct_text', () => {
  it('patches the text route with the correction', async () => {
    const { client, calls } = createFakeClient({
      ...baseResponse,
      correction: { editedAt: '2026-05-02T00:00:00.000Z', editedById: 'user12345' },
    });

    const result = await attachmentCorrectTextTool.run(client, {
      attachmentId: 'attachment1',
      text: 'korrigierte Fassung',
    });

    expect(calls).toEqual([
      {
        method: 'PATCH',
        path: '/api/attachments/attachment1/text',
        body: { text: 'korrigierte Fassung' },
      },
    ]);
    expect(result.text).toContain('gespeichert');
  });

  it('clears a correction with text: null', async () => {
    const { client, calls } = createFakeClient(baseResponse);

    const result = await attachmentCorrectTextTool.run(client, {
      attachmentId: 'attachment1',
      text: null,
    });

    expect(calls).toEqual([
      { method: 'PATCH', path: '/api/attachments/attachment1/text', body: { text: null } },
    ]);
    expect(result.text).toContain('verworfen');
  });
});

describe('exo_attachment_upload', () => {
  const uploadResponse = {
    attachment: {
      id: 'attachment1',
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'zahlen.csv',
      mimeType: 'text/csv',
      byteSize: 12,
      createdById: 'user12345',
      createdAt: '2026-09-20T00:00:00.000Z',
    },
    // A presigned object-storage URL, which is the one that must never end up
    // in a page; `embedUrl` beside it is the one that belongs there (issue #117).
    downloadUrl: 'https://storage.example/objects/attachment1?signature=abc',
    embedUrl: '/api/attachments/attachment1/download',
  };

  it('declares the type of a format that has no magic bytes', async () => {
    // Without this the server sees `application/octet-stream` over text and
    // refuses it, so the browser could upload a CSV and no agent could.
    const { client, calls } = createFakeClient(uploadResponse);

    await attachmentUploadTool.run(client, {
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'zahlen.csv',
      contentBase64: Buffer.from('a,b\n1,2\n').toString('base64'),
    });

    expect(calls[0]?.contentType).toBe('text/csv');
  });

  it('leaves a binary format to the magic bytes', async () => {
    const { client, calls } = createFakeClient(uploadResponse);

    await attachmentUploadTool.run(client, {
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'bericht.docx',
      contentBase64: Buffer.from('PK').toString('base64'),
    });

    expect(calls[0]?.contentType).toBe('application/octet-stream');
  });

  it('sends the database cell beside the page, and says the file is in it (issue #245)', async () => {
    const { client, calls } = createFakeClient(uploadResponse);

    const result = await attachmentUploadTool.run(client, {
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'zahlen.csv',
      contentBase64: Buffer.from('a,b\n').toString('base64'),
      propertyId: 'files123456',
    });

    expect(calls[0]?.fields).toEqual({ documentId: 'doc123456', propertyId: 'files123456' });
    expect(result.text).toContain('in die Zelle der Spalte files123456 gelegt');
    expect(result.text).not.toContain('Einbetten mit');
  });

  it('sends the page the file belongs to', async () => {
    const { client, calls } = createFakeClient(uploadResponse);

    await attachmentUploadTool.run(client, {
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'foto.jpg',
      contentBase64: Buffer.from('x').toString('base64'),
    });

    expect(calls[0]?.fields).toEqual({ documentId: 'doc123456' });
  });
});

/**
 * A file uploaded to no page is reachable from no screen and deleted by
 * nothing, and the first agent to use the ticket made one because the page
 * was optional. So none of the three upload tools accepts a call without it.
 */
describe('the page an upload belongs to', () => {
  const cases = [
    {
      tool: attachmentUploadTool,
      input: { workspaceId: 'ws1234567', filename: 'a.jpg', contentBase64: 'eA==' },
    },
    {
      tool: attachmentUploadUrlTool,
      input: { workspaceId: 'ws1234567', url: 'https://example.org/a.jpg' },
    },
    { tool: attachmentUploadTicketTool, input: { workspaceId: 'ws1234567' } },
  ];

  for (const { tool, input } of cases) {
    it(`${tool.name} refuses to upload to no page`, async () => {
      const { client, calls } = createFakeClient({});
      await expect(tool.run(client, input)).rejects.toBeInstanceOf(ToolInputValidationError);
      await expect(tool.run(client, { ...input, documentId: null })).rejects.toBeInstanceOf(
        ToolInputValidationError,
      );
      expect(calls).toEqual([]);
    });
  }
});

const ticket = {
  id: 'ticket12345',
  workspaceId: 'ws1234567',
  documentId: 'doc123456',
  filename: null,
  propertyId: null,
  state: 'open' as const,
  expiresAt: '2026-09-25T12:10:00.000Z',
  usedAt: null,
  attachmentId: null,
  embedUrl: null,
  createdAt: '2026-09-25T12:00:00.000Z',
};

/**
 * Upload tickets (ADR-064). What has to survive a rewrite: the answer carries a
 * command that works as written, and the status reads out the address that
 * belongs in a page -- the model sees `text`, not `data`.
 */
describe('exo_attachment_upload_ticket', () => {
  it('mints the ticket and hands back a command that uploads to it', async () => {
    const uploadUrl = 'https://exocortex.test/api/attachments/upload/' + 'a'.repeat(43);
    const { client, calls } = createFakeClient({ ticket, uploadUrl });

    const result = await attachmentUploadTicketTool.run(client, {
      workspaceId: 'ws1234567',
      documentId: 'doc123456',
      filename: null,
    });

    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/workspaces/ws1234567/attachments/upload-tickets',
        body: { documentId: 'doc123456', filename: null, propertyId: null },
      },
    ]);
    expect(result.text).toContain(`curl -sS -F "file=@/pfad/zur/datei" '${uploadUrl}'`);
    expect(result.text).toContain('embedUrl');
    expect(result.text).toContain('ticketId ticket12345');
  });

  it('is offered to MCP clients only, never to the built-in AI', () => {
    // The built-in loop has no files and no shell to use the address with.
    expect(attachmentUploadTicketTool.surfaces).toEqual(['mcp']);
    expect(attachmentUploadTicketGetTool.surfaces).toEqual(['mcp']);
  });
});

describe('exo_attachment_upload_ticket_get', () => {
  it('reads out the embed address once the file has arrived', async () => {
    const { client, calls } = createFakeClient({
      ticket: {
        ...ticket,
        state: 'used',
        usedAt: '2026-09-25T12:01:00.000Z',
        attachmentId: 'file1234567',
        embedUrl: '/api/attachments/file1234567/download',
      },
    });

    const result = await attachmentUploadTicketGetTool.run(client, {
      workspaceId: 'ws1234567',
      ticketId: 'ticket12345',
    });

    expect(calls[0]?.path).toBe('/api/workspaces/ws1234567/attachments/upload-tickets/ticket12345');
    expect(result.text).toContain('![Beschreibung](/api/attachments/file1234567/download)');
  });

  it('says what to do about an open and an expired ticket', async () => {
    const open = await attachmentUploadTicketGetTool.run(createFakeClient({ ticket }).client, {
      workspaceId: 'ws1234567',
      ticketId: 'ticket12345',
    });
    expect(open.text).toContain('offen');

    const expired = await attachmentUploadTicketGetTool.run(
      createFakeClient({ ticket: { ...ticket, state: 'expired' } }).client,
      { workspaceId: 'ws1234567', ticketId: 'ticket12345' },
    );
    expect(expired.text).toContain('neues Ticket');
  });
});

const imageResponse = {
  attachmentId: 'image0001',
  documentId: 'document01',
  filename: 'diff.png',
  sourceMimeType: 'image/png',
  sourceByteSize: 2048,
  originalWidth: 800,
  originalHeight: 600,
  mimeType: 'image/png' as const,
  byteSize: 2048,
  width: 800,
  height: 600,
  resized: false,
  data: 'iVBORw0KGgo=',
};

describe('exo_attachment_read_image (issue #204)', () => {
  it('hands the picture over as an image element and keeps the bytes out of data', async () => {
    const { client, calls } = createFakeClient(imageResponse);
    const result = await attachmentReadImageTool.run(client, {
      attachmentId: 'image0001',
      maxEdge: 1024,
    });

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/attachments/image0001/image',
        query: { maxEdge: 1024 },
        body: undefined,
      },
    ]);
    expect(result.images).toEqual([{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }]);
    expect(result.data).not.toHaveProperty('data');
    expect(result.text).toContain('800×600');
    expect(result.text).toContain('Pixel für Pixel');

    expect(toMcpResult(result).content).toEqual([
      { type: 'text', text: result.text },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]);
  });

  it('says when the picture was scaled down and how to get more detail', async () => {
    const { client } = createFakeClient({
      ...imageResponse,
      originalWidth: 4000,
      originalHeight: 3000,
      width: 1568,
      height: 1176,
      resized: true,
    });
    const result = await attachmentReadImageTool.run(client, { attachmentId: 'image0001' });
    expect(result.text).toContain('Verkleinert vom Original (4000×3000 px');
    expect(result.text).toContain('exo_attachment_download_ticket');
  });

  it('is fenced as attachment content and read-only on both agent surfaces', () => {
    expect(attachmentReadImageTool.untrustedOutput).toBe('attachment');
    expect(attachmentReadImageTool.mutating).toBe(false);
    expect(attachmentReadImageTool.surfaces).toEqual(['mcp', 'ai']);
  });

  it('refuses an edge outside the limits before calling anything', async () => {
    const { client, calls } = createFakeClient(imageResponse);
    await expect(
      attachmentReadImageTool.run(client, { attachmentId: 'image0001', maxEdge: 10_000 }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
    expect(calls).toHaveLength(0);
  });
});

describe('exo_attachment_download_ticket (issue #204)', () => {
  it('mints a ticket and writes a curl line that cannot break out of its quotes', async () => {
    const { client, calls } = createFakeClient({
      ticket: {
        id: 'ticket0001',
        attachmentId: 'attach0001',
        filename: "../bericht'; rm -rf ~.pdf",
        mimeType: 'application/pdf',
        byteSize: 1234,
        expiresAt: '2026-10-14T12:10:00.000Z',
        createdAt: '2026-10-14T12:00:00.000Z',
      },
      downloadUrl: 'https://exocortex.app/api/attachments/download/secret',
    });
    const result = await attachmentDownloadTicketTool.run(client, { attachmentId: 'attach0001' });

    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/attachments/attach0001/download-tickets',
        query: undefined,
        body: undefined,
      },
    ]);
    expect(result.text).toContain(
      "curl -sS -o '_bericht__ rm -rf _.pdf' 'https://exocortex.app/api/attachments/download/secret'",
    );
    expect(attachmentDownloadTicketTool.mutating).toBe(false);
    expect(attachmentDownloadTicketTool.surfaces).toEqual(['mcp']);
  });
});

describe('exo_attachment_download_url (issue #272, ADR-126)', () => {
  it('reads the signed address and writes a resumable curl line', async () => {
    const { client, calls } = createFakeClient({
      attachmentId: 'attach0001',
      filename: "film'; rm.webm",
      mimeType: 'video/webm',
      byteSize: 4_000_000_000,
      url: 'https://storage.test/bucket/key?X-Amz-Signature=abc',
      expiresAt: '2026-12-14T12:05:00.000Z',
    });
    const result = await attachmentDownloadUrlTool.run(client, { attachmentId: 'attach0001' });

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/attachments/attach0001/download-url',
        query: undefined,
        body: undefined,
      },
    ]);
    expect(result.text).toContain(
      "curl -sS -C - -o 'film__ rm.webm' 'https://storage.test/bucket/key?X-Amz-Signature=abc'",
    );
    expect(attachmentDownloadUrlTool.mutating).toBe(false);
    expect(attachmentDownloadUrlTool.surfaces).toEqual(['mcp']);
  });
});

describe('exo_attachment_edit_image (issue #311)', () => {
  const edited = {
    attachment: {
      id: 'edited001',
      workspaceId: 'workspace1',
      documentId: 'doc123456',
      filename: 'foto.png',
      mimeType: 'image/png',
      byteSize: 1_200,
      createdById: 'user12345',
      createdAt: '2026-12-02T00:00:00.000Z',
    },
    downloadUrl: 'https://storage.example/presigned',
    embedUrl: '/api/attachments/edited001/download',
    sourceAttachmentId: 'image0001',
    width: 300,
    height: 400,
  };

  it('posts the edit without the id and names the address to swap in', async () => {
    const { client, calls } = createFakeClient(edited);
    const result = await attachmentEditImageTool.run(client, {
      attachmentId: 'image0001',
      rotate: 90,
      crop: { x: 0.1, y: 0, width: 0.5, height: 1 },
    });

    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/attachments/image0001/edit',
        query: undefined,
        body: {
          rotate: 90,
          flipHorizontal: false,
          flipVertical: false,
          crop: { x: 0.1, y: 0, width: 0.5, height: 1 },
        },
      },
    ]);
    expect(result.text).toContain('/api/attachments/edited001/download');
    expect(result.text).toContain('300 × 400');
    expect(result.text).not.toContain('presigned');
  });

  it('refuses an edit that changes nothing and a crop past the edge', async () => {
    const { client } = createFakeClient(edited);
    await expect(
      attachmentEditImageTool.run(client, { attachmentId: 'image0001' }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
    await expect(
      attachmentEditImageTool.run(client, {
        attachmentId: 'image0001',
        crop: { x: 0.6, y: 0, width: 0.5, height: 1 },
      }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
  });
});
