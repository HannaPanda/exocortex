import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient, ExocortexApiError } from '../client.js';
import { ToolInputValidationError } from '../tool.js';

import { attachmentEmbedUrlsTool } from './web-images.js';

/**
 * Pictures from the web in one call (issue #212, decision of 2026-12-09): every
 * address goes through the ordinary import, and the embeds land in one write
 * at the named block, so a run of the built-in AI needs no second step after
 * the call that marks it as having read the web.
 */

interface RecordedCall {
  method?: string;
  path: string;
  body?: unknown;
}

const NOW = '2026-12-09T12:00:00.000Z';

function attachmentFor(url: string, mimeType: string) {
  const name = url.split('/').pop() ?? 'datei';
  const id = `attachment-${name.replace(/\W/gu, '')}`;
  return {
    attachment: {
      id,
      workspaceId: 'workspace1',
      documentId: 'document1',
      filename: name,
      mimeType,
      byteSize: 1234,
      createdById: 'person0001',
      createdAt: NOW,
    },
    downloadUrl: `https://s3.example/${id}`,
    embedUrl: `/api/attachments/${id}/download`,
  };
}

const writeResponse = {
  documentId: 'document1',
  snapshotId: 'snapshot1',
  yjsUpdatedAt: NOW,
  schemaVersion: 7,
  byteSize: 400,
  appliedToLiveSession: false,
  warnings: [],
};

function fakeClient(options: { refuse?: string[]; writeFails?: boolean } = {}) {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({ method: input.method, path: input.path, body: input.body });
      if (input.path.endsWith('/attachments/from-url')) {
        const { url } = input.body as { url: string };
        if (options.refuse?.includes(url)) {
          throw new ExocortexApiError('remote_fetch_failed', 'Nicht erreichbar', 422, 'corr1');
        }
        const mime = url.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg';
        return input.responseSchema.parse(attachmentFor(url, mime));
      }
      if (options.writeFails === true) {
        throw new ExocortexApiError('document_content_conflict', 'Seite geändert', 409, 'corr2');
      }
      const blockIds = input.path.endsWith('/block') ? ['b-new1', 'b-new2'] : undefined;
      return input.responseSchema.parse(
        blockIds === undefined ? writeResponse : { ...writeResponse, blockIds, replacements: 1 },
      );
    },
    async upload() {
      throw new Error('not used');
    },
  };
  return { client, calls };
}

const base = { workspaceId: 'workspace1', documentId: 'document1' };

describe('exo_attachment_embed_urls', () => {
  it('imports every address onto the page and embeds them at the block, in order', async () => {
    const { client, calls } = fakeClient();
    const result = await attachmentEmbedUrlsTool.run(client, {
      ...base,
      images: [
        { url: 'https://upload.wikimedia.org/a.jpg', alt: 'Die [Neue] Balan' },
        { url: 'https://upload.wikimedia.org/b.jpg' },
      ],
      blockId: 'blockaaa1',
      mode: 'replace',
    });

    const imports = calls.filter((call) => call.path.endsWith('/from-url'));
    expect(imports.map((call) => call.path)).toEqual([
      '/api/workspaces/workspace1/attachments/from-url',
      '/api/workspaces/workspace1/attachments/from-url',
    ]);
    expect(imports[0]?.body).toEqual({
      url: 'https://upload.wikimedia.org/a.jpg',
      documentId: 'document1',
      filename: null,
      propertyId: null,
    });
    const write = calls.at(-1);
    expect(write?.path).toBe('/api/documents/document1/content/block');
    expect(write?.body).toEqual({
      blockId: 'blockaaa1',
      mode: 'replace',
      expectedYjsUpdatedAt: undefined,
      markdown:
        '![Die Neue Balan](/api/attachments/attachment-ajpg/download)\n\n' +
        '![b](/api/attachments/attachment-bjpg/download)',
    });
    expect(result.text).toContain('2 von 2 Bildern anstelle von Block blockaaa1');
    expect(result.text).toContain('snapshot1');
  });

  it('appends to the end of the page without a block, and links a file that is no picture', async () => {
    const { client, calls } = fakeClient();
    await attachmentEmbedUrlsTool.run(client, {
      ...base,
      images: [{ url: 'https://example.org/plan.pdf', alt: 'Lageplan' }],
    });
    const write = calls.at(-1);
    expect(write?.path).toBe('/api/documents/document1/content');
    expect(write?.body).toMatchObject({
      mode: 'append',
      markdown: '[Lageplan](/api/attachments/attachment-planpdf/download)',
    });
  });

  it('embeds the pictures it got and names the address it could not fetch', async () => {
    const { client, calls } = fakeClient({ refuse: ['https://example.org/weg.jpg'] });
    const result = await attachmentEmbedUrlsTool.run(client, {
      ...base,
      images: [{ url: 'https://example.org/weg.jpg' }, { url: 'https://example.org/da.jpg' }],
      blockId: 'blockaaa1',
    });
    expect(calls.at(-1)?.body).toMatchObject({
      markdown: '![da](/api/attachments/attachment-dajpg/download)',
    });
    expect(result.text).toContain('1 von 2 Bildern hinter Block blockaaa1');
    expect(result.text).toContain('Nicht geholt: https://example.org/weg.jpg');
    expect(result.text).toContain('remote_fetch_failed');
  });

  it('writes nothing when no address could be fetched', async () => {
    const { client, calls } = fakeClient({ refuse: ['https://example.org/weg.jpg'] });
    await expect(
      attachmentEmbedUrlsTool.run(client, {
        ...base,
        images: [{ url: 'https://example.org/weg.jpg' }],
      }),
    ).rejects.toThrow(/Kein Bild geholt/u);
    expect(calls.every((call) => call.path.endsWith('/from-url'))).toBe(true);
  });

  it('says which files are attached already when the write is refused', async () => {
    const { client } = fakeClient({ writeFails: true });
    const failure = attachmentEmbedUrlsTool.run(client, {
      ...base,
      images: [{ url: 'https://example.org/da.jpg' }],
      blockId: 'blockaaa1',
    });
    await expect(failure).rejects.toBeInstanceOf(ExocortexApiError);
    await expect(failure).rejects.toThrow(/schon Anhänge der Seite.*attachment-dajpg/u);
  });

  it('refuses a replace without a block, and more than six addresses', async () => {
    const { client } = fakeClient();
    await expect(
      attachmentEmbedUrlsTool.run(client, {
        ...base,
        images: [{ url: 'https://example.org/a.jpg' }],
        mode: 'replace',
      }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
    await expect(
      attachmentEmbedUrlsTool.run(client, {
        ...base,
        images: Array.from({ length: 7 }, (_, index) => ({ url: `https://e.org/${index}.jpg` })),
      }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
  });

  it('is fenced as web content like the single import (ADR-030)', () => {
    expect(attachmentEmbedUrlsTool.untrustedOutput).toBe('web');
    expect(attachmentEmbedUrlsTool.mutating).toBe(true);
    expect(attachmentEmbedUrlsTool.surfaces).toEqual(['mcp', 'ai']);
  });
});
