import { describe, expect, it, vi } from 'vitest';

import { AiProviderError, type ImageGenerator } from '@exocortex/ai';
import { type AiUsage, type ImageGenerationJob, type Settings } from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { type ResolvedAiKey, WorkspaceKeyUnreadableError } from '../ai-key';

import { createImageGenerationProcessor, generatedImageFilename } from './image-generation';
import { type ImageRunRecord } from './image-run';

/**
 * A picture drawn on request (issue #350, ADR-106): where it is uploaded,
 * who pays and what the usage report learns. Stubs only; the keys are
 * placeholders, never real secrets.
 */

const settings = {
  'ai.enabled': true,
  'ai.imageGenerationEnabled': true,
  'ai.imageModelSlug': 'test/image',
  'ai.timeoutMs': 600_000,
} as unknown as Settings;

const usage: AiUsage = {
  inputTokens: 10,
  outputTokens: 1_290,
  cachedInputTokens: 0,
  provider: 'openrouter',
  servedBy: 'Google',
  model: 'test/image',
  providerCostMicroUsd: 38_700,
  durationMs: 9_000,
};

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const chatTarget: ImageGenerationJob['target'] = {
  kind: 'conversation',
  conversationId: 'conversation1',
  runId: 'run00001',
  documentId: null,
};

function job(
  target: ImageGenerationJob['target'] = chatTarget,
  sourceAttachmentId: string | null = null,
) {
  return {
    payload: {
      correlationId: 'c1',
      workspaceId: 'ws000001',
      userId: 'user0001',
      prompt: 'Ein Fuchs im Schnee',
      sourceAttachmentId,
      target,
    },
    logger,
  } as unknown as Parameters<ReturnType<typeof createImageGenerationProcessor>>[0];
}

function setup(input: {
  key?: ResolvedAiKey | WorkspaceKeyUnreadableError;
  generate?: ImageGenerator['generate'];
  settings?: Settings;
  readImage?: (input: { method: string; path: string }) => Promise<unknown>;
}) {
  const records: ImageRunRecord[] = [];
  const generate = vi.fn(
    input.generate ??
      (async () => ({
        data: Buffer.from('png'),
        mimeType: 'image/png',
        model: 'test/image',
        usage,
      })),
  );
  const generator: ImageGenerator = { model: 'test/image', provider: 'openrouter', generate };
  const imageGeneratorFor = vi.fn((_slug: string | null, _apiKey?: string) => generator);
  const upload = vi.fn(async (_input: { path: string; fields?: Record<string, string> }) => ({
    attachment: { id: 'picture1' },
  }));
  const request = vi.fn(
    input.readImage ??
      (async () => ({
        attachmentId: 'source01',
        documentId: null,
        filename: 'portrait.png',
        sourceMimeType: 'image/png',
        sourceByteSize: 3,
        originalWidth: 1,
        originalHeight: 1,
        mimeType: 'image/png',
        byteSize: 3,
        width: 1,
        height: 1,
        resized: false,
        data: Buffer.from('src').toString('base64'),
      })),
  );
  const processor = createImageGenerationProcessor({
    imageGeneratorFor,
    companionKeyFor: vi.fn(async () => {
      const key = input.key ?? { apiKey: 'deployment-test-key', usedOwnKey: false };
      if (key instanceof WorkspaceKeyUnreadableError) throw key;
      return key;
    }),
    recordImageRun: vi.fn(async (record: ImageRunRecord) => {
      records.push(record);
    }),
    apiClientFor: () => ({ upload, request }) as unknown as ExocortexApiClient,
    settings: vi.fn(async () => input.settings ?? settings),
  });
  return { processor, records, upload, request, generate, imageGeneratorFor };
}

describe('createImageGenerationProcessor (issue #350)', () => {
  it('puts a chat picture into the conversation, marked with the run, and counts it', async () => {
    const { processor, records, upload, generate } = setup({});
    const result = await processor(job());

    expect(result).toEqual({ outcome: 'ready', attachmentId: 'picture1', model: 'test/image' });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'Ein Fuchs im Schnee',
        framing: 'free',
        timeoutMs: 120_000,
      }),
    );
    expect(upload.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/ai/conversations/conversation1/attachments',
      fields: { generatedByRunId: 'run00001' },
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      workspaceId: 'ws000001',
      documentId: null,
      status: 'COMPLETED',
      billing: null,
      usage,
    });
  });

  it('puts a page picture onto the page and pays with the workspace key', async () => {
    const { processor, records, upload, imageGeneratorFor } = setup({
      key: {
        apiKey: 'workspace-test-key',
        usedOwnKey: true,
        connection: {
          id: 'aic_ws2',
          scope: 'WORKSPACE',
          provider: 'openrouter',
          ownerUserId: null,
          reason: 'policy',
        },
      },
    });
    await processor(job({ kind: 'page', documentId: 'page0001', workspaceId: 'ws000002' }));

    expect(imageGeneratorFor).toHaveBeenCalledWith('test/image', 'workspace-test-key');
    expect(upload.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/workspaces/ws000002/attachments',
      fields: { documentId: 'page0001' },
    });
    expect(records[0]).toMatchObject({
      documentId: 'page0001',
      billing: { connectionId: 'aic_ws2', scope: 'WORKSPACE', reason: 'policy' },
    });
  });

  it('answers unavailable without asking a model when pictures are switched off', async () => {
    const { processor, records, generate } = setup({
      settings: { ...settings, 'ai.imageGenerationEnabled': false } as Settings,
    });
    const result = await processor(job());
    expect(result).toEqual({ outcome: 'failed', error: { code: 'unavailable' } });
    expect(generate).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('stops at a workspace key it cannot read, and records nothing', async () => {
    const { processor, records } = setup({ key: new WorkspaceKeyUnreadableError('undecryptable') });
    const result = await processor(job());
    expect(result).toEqual({
      outcome: 'failed',
      error: { code: 'key_unreadable', reason: 'undecryptable' },
    });
    expect(records).toEqual([]);
  });

  it('names a refused key and records the failed call', async () => {
    const { processor, records, upload } = setup({
      generate: async () => {
        throw new AiProviderError('ai_image_unavailable', 'no credits', { status: 402 });
      },
    });
    const result = await processor(job());
    expect(result).toEqual({
      outcome: 'failed',
      error: { code: 'key_refused', reason: 'credits', ownKey: false },
    });
    expect(upload).not.toHaveBeenCalled();
    expect(records[0]).toMatchObject({ status: 'FAILED' });
  });

  it('reads the picture to change as the asker and sends it along', async () => {
    const { processor, request, generate } = setup({});
    const result = await processor(job(chatTarget, 'source01'));
    expect(result).toMatchObject({ outcome: 'ready' });
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: 'GET',
      path: '/api/attachments/source01/image',
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceImage: { data: Buffer.from('src'), mimeType: 'image/png' },
      }),
    );
  });

  it('pays for nothing when the picture to change cannot be read', async () => {
    const { processor, records, generate } = setup({
      readImage: async () => {
        throw new Error('attachment_access_denied');
      },
    });
    const result = await processor(job(chatTarget, 'source01'));
    expect(result).toEqual({ outcome: 'failed', error: { code: 'source_unreadable' } });
    expect(generate).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('says the model cannot edit when it refuses the picture, and counts the call', async () => {
    const { processor, records } = setup({
      generate: async () => {
        throw new AiProviderError('ai_image_unavailable', 'no image input', { status: 400 });
      },
    });
    const result = await processor(job(chatTarget, 'source01'));
    expect(result).toEqual({
      outcome: 'failed',
      error: { code: 'edit_unsupported', model: 'test/image' },
    });
    expect(records[0]).toMatchObject({ status: 'FAILED' });
  });

  it('names the file after the type the model answered with', () => {
    expect(generatedImageFilename('image/png')).toBe('ki-bild.png');
    expect(generatedImageFilename('image/jpeg')).toBe('ki-bild.jpg');
    expect(generatedImageFilename('image/webp')).toBe('ki-bild.webp');
  });
});
