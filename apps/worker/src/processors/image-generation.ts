import { AiImageEmptyError, AiProviderError, type ImageGenerator } from '@exocortex/ai';
import {
  type AiUsage,
  ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE,
  attachmentImageResponseSchema,
  type ImageGenerationError,
  type ImageGenerationJob,
  type ImageGenerationResult,
  type QUEUE_NAMES,
  type Settings,
  uploadAttachmentResponseSchema,
  uploadChatAttachmentResponseSchema,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';

import { needsOwnKey, type ResolvedAiKey, WorkspaceKeyUnreadableError } from '../ai-key';
import { type CompanionKeyResolver } from '../run-provider';

import { coverFailure } from './document-cover';
import { type ImageRunRecord, type ImageRunRecorder, pictureBilling } from './image-run';

/**
 * The longest an image model is given for one picture, whatever
 * `ai.timeoutMs` allows: the request waiting for it gives up after two and a
 * half minutes (`IMAGE_GENERATION_WAIT_MS` in the API).
 */
export const IMAGE_MODEL_TIMEOUT_MS = 120_000;

export interface ImageGenerationDependencies {
  imageGeneratorFor: (modelSlug: string | null, apiKey?: string) => ImageGenerator | null;
  /** Who pays for the picture, or `null` when it is left out (issue #406, stage 3). */
  companionKeyFor: CompanionKeyResolver;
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
 * Statuses with which a provider refuses a request it cannot serve before
 * answering. With a picture to change attached, that is an image model that
 * draws but does not edit, which is worth saying instead of "failed".
 */
const EDIT_REFUSED_STATUSES = new Set([400, 404, 415, 422]);

/** How a failed call ends for the request: the cover's reading, plus the edit refusal. */
export function imageFailure(
  error: unknown,
  model: string,
  usedOwnKey: boolean,
  editing: boolean,
): { error: ImageGenerationError; record: ReturnType<typeof coverFailure> } {
  const failure = coverFailure(error, model, usedOwnKey);
  if (
    editing &&
    error instanceof AiProviderError &&
    error.code === 'ai_image_unavailable' &&
    EDIT_REFUSED_STATUSES.has(error.status ?? 0)
  ) {
    return { error: { code: 'edit_unsupported', model }, record: failure };
  }
  return {
    error: failure.status === 'TIMED_OUT' ? { code: 'timed_out' } : failure.detail,
    record: failure,
  };
}

/** The picture to change, read as the person who asked through the ordinary image read. */
async function readSourceImage(
  apiClient: ExocortexApiClient,
  attachmentId: string,
): Promise<{ data: Buffer; mimeType: string } | null> {
  try {
    const image = await apiClient.request({
      method: 'GET',
      path: `/api/attachments/${attachmentId}/image`,
      query: { maxEdge: ATTACHMENT_IMAGE_DEFAULT_MAX_EDGE },
      responseSchema: attachmentImageResponseSchema,
    });
    return { data: Buffer.from(image.data, 'base64'), mimeType: image.mimeType };
  } catch {
    return null;
  }
}

/** Hands the picture to the API as the asker: onto the page, or into the chat under its run. */
async function uploadPicture(
  apiClient: ExocortexApiClient,
  target: ImageGenerationJob['target'],
  image: { data: Buffer; mimeType: string },
): Promise<string> {
  const file = {
    filename: generatedImageFilename(image.mimeType),
    contentType: image.mimeType,
    bytes: image.data,
  };
  if (target.kind === 'page') {
    const uploaded = await apiClient.upload({
      ...file,
      path: `/api/workspaces/${target.workspaceId}/attachments`,
      fields: { documentId: target.documentId },
      responseSchema: uploadAttachmentResponseSchema,
    });
    return uploaded.attachment.id;
  }
  const uploaded = await apiClient.upload({
    ...file,
    path: `/api/ai/conversations/${target.conversationId}/attachments`,
    fields: { generatedByRunId: target.runId },
    responseSchema: uploadChatAttachmentResponseSchema,
  });
  return uploaded.attachment.id;
}

/** Why no key could be chosen, as the request is told. While pictures are off, that is the reason. */
function keyFailure(error: unknown, enabled: boolean, logger: Logger): ImageGenerationError {
  if (error instanceof WorkspaceKeyUnreadableError) {
    logger.warn('Picture refused: the workspace key cannot be read', { reason: error.reason });
    return enabled ? { code: 'key_unreadable', reason: error.reason } : { code: 'unavailable' };
  }
  if (needsOwnKey(error)) return { code: enabled ? 'own_key_required' : 'unavailable' };
  logger.error('Could not resolve whose key pays for the picture', error);
  return { code: 'failed' };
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

    let key: ResolvedAiKey | null;
    try {
      // Paid like the person's chat (issue #406, stage 3); a picture a run
      // on the person's own connection asked for is paid by their own
      // OpenRouter connection or not drawn, never by a shared key.
      key = await dependencies.companionKeyFor(payload.workspaceId, {
        purpose: 'image',
        principal: { kind: 'user', userId: payload.userId },
        anchorRunId: payload.target.runId ?? null,
      });
    } catch (error: unknown) {
      return { outcome: 'failed', error: keyFailure(error, enabled, logger) };
    }

    const generator =
      enabled && key !== null
        ? dependencies.imageGeneratorFor(
            settings['ai.imageModelSlug'],
            key.usedOwnKey ? key.apiKey : undefined,
          )
        : null;
    if (generator === null || dependencies.apiClientFor === null) {
      return { outcome: 'failed', error: { code: 'unavailable' } };
    }

    const usedOwnKey = key !== null && key.usedOwnKey && generator.provider === 'openrouter';
    const billing = pictureBilling(generator.provider, key);
    const { target } = payload;
    const apiClient = dependencies.apiClientFor(payload.userId);
    // A picture to change is read before anything is paid for; one that
    // cannot be read ends the request without asking a model.
    const sourceId = payload.sourceAttachmentId ?? null;
    const sourceImage = sourceId === null ? undefined : await readSourceImage(apiClient, sourceId);
    if (sourceImage === null) return { outcome: 'failed', error: { code: 'source_unreadable' } };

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
        billing,
        startedAt,
        finishedAt: new Date(),
        correlationId: payload.correlationId,
        ...outcome,
      });

    try {
      const image = await generator.generate({
        prompt: payload.prompt,
        framing: 'free',
        sourceImage,
        timeoutMs: Math.min(settings['ai.timeoutMs'], IMAGE_MODEL_TIMEOUT_MS),
        correlationId: payload.correlationId,
      });
      usage = image.usage;
      const attachmentId = await uploadPicture(apiClient, target, image);

      logger.info('Picture generated', {
        target: target.kind,
        edited: sourceImage !== undefined,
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
        edited: sourceImage !== undefined,
        model: generator.model,
        usedOwnKey,
      });
      if (usage === null && error instanceof AiImageEmptyError) usage = error.usage;
      const failure = imageFailure(error, generator.model, usedOwnKey, sourceImage !== undefined);
      await record({
        status: failure.record.status,
        errorCode: failure.record.errorCode,
        diagnosis: failure.record.diagnosis,
      });
      return { outcome: 'failed', error: failure.error };
    }
  };
}
