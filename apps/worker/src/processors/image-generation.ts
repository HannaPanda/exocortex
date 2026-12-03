import { AiImageEmptyError, type ImageGenerator } from '@exocortex/ai';
import {
  type AiUsage,
  type ImageGenerationResult,
  type QUEUE_NAMES,
  type Settings,
  uploadAttachmentResponseSchema,
  uploadChatAttachmentResponseSchema,
} from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';

import { type AiKeyResolver, WorkspaceKeyUnreadableError } from '../ai-key';

import { coverFailure } from './document-cover';
import { type ImageRunRecord, type ImageRunRecorder } from './image-run';

/**
 * The longest an image model is given for one picture, whatever
 * `ai.timeoutMs` allows: the request waiting for it gives up after two and a
 * half minutes (`IMAGE_GENERATION_WAIT_MS` in the API).
 */
export const IMAGE_MODEL_TIMEOUT_MS = 120_000;

export interface ImageGenerationDependencies {
  imageGeneratorFor: (modelSlug: string | null, apiKey?: string) => ImageGenerator | null;
  aiKeyFor: AiKeyResolver;
  recordImageRun: ImageRunRecorder;
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  settings: (workspaceId?: string) => Promise<Settings>;
}

type ImageGenerationContext = JobContext<typeof QUEUE_NAMES.imageGeneration>;

/** The file name a drawn picture gets, from the type the model answered with. */
export function generatedImageFilename(mimeType: string): string {
  const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';
  return `ki-bild.${extension}`;
}

/**
 * Draws a picture somebody asked for outside a page cover (issue #350,
 * ADR-106) and hands it to the API.
 *
 * Everything a cover decided holds here too (ADR-090, ADR-091): the
 * workspace the API named pays, with its own key when it has one; a refused
 * or unreadable key ends the picture with that reason and nothing steps in;
 * every picture asked of a model is one `ai_run` of kind IMAGE; and a failure
 * is never retried, because each attempt is paid.
 *
 * The picture reaches storage through the ordinary upload, as the person who
 * asked (ADR-014): onto the page, or into the conversation marked with the
 * run that drew it. The job answers the request waiting for it and never
 * throws, so the request hears why.
 */
export function createImageGenerationProcessor(dependencies: ImageGenerationDependencies) {
  return async ({ payload, logger }: ImageGenerationContext): Promise<ImageGenerationResult> => {
    const settings = await dependencies.settings(payload.workspaceId);
    const enabled = settings['ai.enabled'] && settings['ai.imageGenerationEnabled'];

    let key: Awaited<ReturnType<AiKeyResolver>>;
    try {
      key = await dependencies.aiKeyFor(payload.workspaceId);
    } catch (error: unknown) {
      if (error instanceof WorkspaceKeyUnreadableError) {
        logger.warn('Picture refused: the workspace key cannot be read', { reason: error.reason });
        return {
          outcome: 'failed',
          error: enabled
            ? { code: 'key_unreadable', reason: error.reason }
            : { code: 'unavailable' },
        };
      }
      logger.error('Could not resolve whose key pays for the picture', error);
      return { outcome: 'failed', error: { code: 'failed' } };
    }

    const generator = enabled
      ? dependencies.imageGeneratorFor(
          settings['ai.imageModelSlug'],
          key.usedOwnKey ? key.apiKey : undefined,
        )
      : null;
    if (generator === null || dependencies.apiClientFor === null) {
      return { outcome: 'failed', error: { code: 'unavailable' } };
    }

    const usedOwnKey = key.usedOwnKey && generator.provider === 'openrouter';
    const { target } = payload;
    const startedAt = new Date();
    let usage: AiUsage | null = null;
    const record = (outcome: Pick<ImageRunRecord, 'status' | 'errorCode' | 'diagnosis'>) =>
      dependencies.recordImageRun({
        workspaceId: payload.workspaceId,
        documentId: target.documentId,
        userId: payload.userId,
        prompt: payload.prompt,
        provider: generator.provider,
        model: generator.model,
        usage,
        usedOwnKey,
        startedAt,
        finishedAt: new Date(),
        correlationId: payload.correlationId,
        ...outcome,
      });

    try {
      const image = await generator.generate({
        prompt: payload.prompt,
        framing: 'free',
        timeoutMs: Math.min(settings['ai.timeoutMs'], IMAGE_MODEL_TIMEOUT_MS),
        correlationId: payload.correlationId,
      });
      usage = image.usage;

      const apiClient = dependencies.apiClientFor(payload.userId);
      const file = {
        filename: generatedImageFilename(image.mimeType),
        contentType: image.mimeType,
        bytes: image.data,
      };
      const attachmentId =
        target.kind === 'page'
          ? (
              await apiClient.upload({
                ...file,
                path: `/api/workspaces/${target.workspaceId}/attachments`,
                fields: { documentId: target.documentId },
                responseSchema: uploadAttachmentResponseSchema,
              })
            ).attachment.id
          : (
              await apiClient.upload({
                ...file,
                path: `/api/ai/conversations/${target.conversationId}/attachments`,
                fields: { generatedByRunId: target.runId },
                responseSchema: uploadChatAttachmentResponseSchema,
              })
            ).attachment.id;

      logger.info('Picture generated', {
        target: target.kind,
        model: image.model,
        byteSize: image.data.byteLength,
        attachmentId,
        usedOwnKey,
      });
      await record({ status: 'COMPLETED', errorCode: null, diagnosis: null });
      return { outcome: 'ready', attachmentId, model: generator.model };
    } catch (error) {
      logger.error('Picture generation failed', error, {
        target: target.kind,
        model: generator.model,
        usedOwnKey,
      });
      if (usage === null && error instanceof AiImageEmptyError) usage = error.usage;
      const failure = coverFailure(error, generator.model, usedOwnKey);
      await record({
        status: failure.status,
        errorCode: failure.errorCode,
        diagnosis: failure.diagnosis,
      });
      return {
        outcome: 'failed',
        error: failure.status === 'TIMED_OUT' ? { code: 'timed_out' } : failure.detail,
      };
    }
  };
}
