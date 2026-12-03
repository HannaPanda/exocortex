import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { attachmentCopyTool, imageGenerateTool } from './image-generation.js';

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  timeoutMs?: number;
}

function createFakeClient(response: unknown): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({
        method: input.method,
        path: input.path,
        body: input.body,
        timeoutMs: input.timeoutMs,
      });
      return input.responseSchema.parse(response);
    },
    async upload() {
      throw new Error('not used');
    },
  };
  return { client, calls };
}

const image = {
  id: 'picturex1',
  filename: 'ki-bild.png',
  mimeType: 'image/png',
  byteSize: 1234,
  model: 'google/test-image',
  embedUrl: '/api/attachments/picturex1/download',
};

describe('exo_image_generate (issue #350)', () => {
  it('draws into the chat without a page and waits longer than the default', async () => {
    const { client, calls } = createFakeClient({
      outcome: 'ready',
      image: { ...image, documentId: null, conversationId: 'conversation1x' },
    });
    const result = await imageGenerateTool.run(client, { prompt: 'Ein Fuchs im Schnee' });
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/ai/images',
        body: { prompt: 'Ein Fuchs im Schnee', documentId: null, sourceAttachmentId: null },
        timeoutMs: 160_000,
      },
    ]);
    expect(result.isError).toBeFalsy();
    expect(result.text).toContain('im Chat unter deiner Antwort');
    expect(result.text).not.toContain('![');
  });

  it('answers with the address to embed for a page', async () => {
    const { client, calls } = createFakeClient({
      outcome: 'ready',
      image: { ...image, documentId: 'pagexxx1', conversationId: null },
    });
    const result = await imageGenerateTool.run(client, { prompt: 'Logo', documentId: 'pagexxx1' });
    expect(calls[0]?.body).toEqual({
      prompt: 'Logo',
      documentId: 'pagexxx1',
      sourceAttachmentId: null,
    });
    expect(result.text).toContain('![Beschreibung](/api/attachments/picturex1/download)');
  });

  it('says why no picture came and that it must not be retried', async () => {
    const { client } = createFakeClient({
      outcome: 'failed',
      error: { code: 'key_refused', reason: 'credits', ownKey: true },
    });
    const result = await imageGenerateTool.run(client, { prompt: 'Ein Fuchs' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('eigene Schlüssel des Arbeitsbereichs hat kein Guthaben');
    expect(result.text).toContain('Nicht wiederholen');
  });
});

describe('exo_image_generate with a picture to change (issue #350)', () => {
  it('sends the picture and says plainly when the model cannot edit', async () => {
    const { client, calls } = createFakeClient({
      outcome: 'failed',
      error: { code: 'edit_unsupported', model: 'test/draw-only' },
    });
    const result = await imageGenerateTool.run(client, {
      prompt: 'Entferne den Fleck',
      sourceAttachmentId: 'picturex1',
    });
    expect(calls[0]?.body).toEqual({
      prompt: 'Entferne den Fleck',
      documentId: null,
      sourceAttachmentId: 'picturex1',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('kein vorhandenes Bild bearbeiten');
  });
});

describe('exo_attachment_copy (issue #350)', () => {
  it('copies onto the page and answers with the address to embed', async () => {
    const { client, calls } = createFakeClient({
      attachment: {
        id: 'copyxxx1',
        workspaceId: 'workspace1x',
        documentId: 'pagexxx1',
        filename: 'ki-bild.png',
        mimeType: 'image/png',
        byteSize: 1234,
        createdById: 'userxxx1',
        createdAt: '2026-12-03T12:00:00.000Z',
      },
      downloadUrl: 'https://storage.example/copy1',
      embedUrl: '/api/attachments/copyxxx1/download',
    });
    const result = await attachmentCopyTool.run(client, {
      attachmentId: 'picturex1',
      documentId: 'pagexxx1',
    });
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/attachments/picturex1/copy',
        body: { documentId: 'pagexxx1' },
        timeoutMs: undefined,
      },
    ]);
    expect(result.text).toContain('![Beschreibung](/api/attachments/copyxxx1/download)');
  });
});
