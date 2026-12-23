import { AiImageEmptyError, AiProviderError, type ImageGenerator } from '@exocortex/ai';
import {
  type AiRunDiagnosis,
  type AiUsage,
  type DocumentCoverErrorDetail,
  documentSummarySchema,
  INFERENCE_POLICIES,
  type QUEUE_NAMES,
  type Settings,
  sharedInferencePolicy,
} from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext, type RedisEventBus } from '@exocortex/queue';

import { needsOwnKey, type ResolvedAiKey, WorkspaceKeyUnreadableError } from '../ai-key';
import { type CompanionKeyResolver } from '../run-provider';

import { keyRefusalReason } from './ai-run/provider-refusal';
import { type ImageRunRecord, type ImageRunRecorder, pictureBilling } from './image-run';

export interface DocumentCoverDependencies {
  /**
   * The generator for the configured model, or `null` when the deployment has
   * none. Built per slug so an admin can change the model without a restart;
   * with an `apiKey` it is paid for by that key instead of the deployment's.
   */
  imageGeneratorFor: (modelSlug: string | null, apiKey?: string) => ImageGenerator | null;
  /**
   * Whose key pays for a picture drawn for this workspace (ADR-023, ADR-090):
   * the person's own when they asked and have one, never an editor's for a
   * cover nobody asked for (issue #406, stage 3).
   */
  companionKeyFor: CompanionKeyResolver;
  /** Writes the picture into the usage report. Never throws. */
  recordImageRun: ImageRunRecorder;
  /**
   * An API client acting as the given user. `null` when the deployment has no
   * service-token secret, which is the same seam that disables the tool loop.
   */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  bus: RedisEventBus;
  settings: (workspaceId?: string) => Promise<Settings>;
}

type CoverJob = JobContext<typeof QUEUE_NAMES.documentCover>;

/** English, for the log and for clients that read `error`. */
function coverErrorMessage(detail: DocumentCoverErrorDetail): string {
  switch (detail.code) {
    case 'unavailable':
      return 'Image generation is not set up for this deployment.';
    case 'no_picture':
      return `The model "${detail.model}" returned no image; it most likely cannot generate images.`;
    case 'key_refused':
      return detail.reason === 'credits'
        ? `The ${detail.ownKey ? "workspace's" : "deployment's"} key has no credits left for a picture.`
        : `The ${detail.ownKey ? "workspace's" : "deployment's"} key was refused.`;
    case 'key_unreadable':
      return detail.reason === 'noEncryptionKey'
        ? "The workspace's own key cannot be read: this deployment has no usable encryption key."
        : "The workspace's own key cannot be decrypted and has to be entered again.";
    case 'own_key_required':
      return "The deployment's key may not pay here, and no key of the workspace or the person is stored.";
    case 'failed':
      return 'The cover could not be generated.';
  }
}

/** How a failed picture ends: what the page is told and what the usage report records. */
interface CoverFailure {
  detail: DocumentCoverErrorDetail;
  status: ImageRunRecord['status'];
  errorCode: string;
  diagnosis: AiRunDiagnosis | null;
}

/**
 * Reads a failure the way a run's is read (issue #225): a refused key says
 * whose key and why, and nothing steps in for it. A model that answered
 * without a picture is the most likely mistake by far, because the admin
 * setting takes any slug and most of them are text-only; saying so beats
 * "please try again", which would be exactly the wrong advice.
 */
export function coverFailure(error: unknown, model: string, ownKey: boolean): CoverFailure {
  if (error instanceof AiProviderError) {
    if (error.code === 'ai_image_empty') {
      return {
        detail: { code: 'no_picture', model },
        status: 'FAILED',
        errorCode: error.code,
        diagnosis: null,
      };
    }
    const reason = keyRefusalReason(error.status ?? undefined);
    if (reason !== null) {
      return {
        detail: { code: 'key_refused', reason, ownKey },
        status: 'FAILED',
        errorCode: error.code,
        diagnosis: {
          key: 'keyRefused',
          args: { reason, provider: 'openrouter', model, ownKey },
        },
      };
    }
    return { detail: { code: 'failed' }, status: 'FAILED', errorCode: error.code, diagnosis: null };
  }
  const aborted = error instanceof Error && error.name === 'AbortError';
  return {
    detail: { code: 'failed' },
    status: aborted ? 'TIMED_OUT' : 'FAILED',
    errorCode: aborted ? 'ai_timeout' : 'ai_image_failed',
    diagnosis: null,
  };
}

/**
 * Draws a page cover from a prompt and installs it.
 *
 * Four things are worth knowing about the shape here.
 *
 * The picture is paid for like a run (issue #252, ADR-090): with the
 * workspace's own OpenRouter key when it has one, the deployment's only when
 * it has none. That workspace is the page's for a member and the reader's own
 * for somebody who reached the page through a share (issue #264), which the
 * API decided and put into the job as `billingWorkspaceId`. A key the provider refuses ends the cover with that reason, and
 * so does a key of the workspace's that this deployment cannot read (issue
 * #260); no other key steps in.
 *
 * Every picture that was asked of a model is recorded as an `ai_run` row of
 * kind `IMAGE`, whatever came of it, so the usage report shows what covers
 * cost, on whose key and in which workspace.
 *
 * The finished image is uploaded through `POST /api/documents/:id/cover` with a
 * service token minted for the requesting user, not written to the database
 * directly. That is ADR-014's rule applied to a processor: the generated cover
 * passes exactly the permission checks, the magic-byte check and the
 * downscaling an uploaded one does, and a user who lost access to the page
 * between asking and answering does not get a cover installed anyway.
 *
 * And a failure is never retried. Every attempt is a paid call to an image
 * model, so silently drawing the same picture three times is the one behaviour
 * this must not have. The job reports the failure to the browser and ends
 * successfully; asking again is the human's decision.
 */
export function createDocumentCoverProcessor(dependencies: DocumentCoverDependencies) {
  const { bus } = dependencies;

  return async ({ payload, logger }: CoverJob): Promise<void> => {
    // A code, never a sentence: the page words it for its reader (issue #98).
    const publish = async (
      status: 'ready' | 'failed',
      errorDetail: DocumentCoverErrorDetail | null,
    ): Promise<void> => {
      await bus.publish({
        type: 'document.cover.generated',
        workspaceId: payload.workspaceId,
        correlationId: payload.correlationId,
        emittedAt: new Date().toISOString(),
        payload: {
          documentId: payload.documentId,
          status,
          error: errorDetail === null ? null : coverErrorMessage(errorDetail),
          errorDetail,
        },
      });
    };

    // The workspace that pays (issue #264): the reader's own for a page they
    // reached through a share, otherwise the page's. It decides whether a
    // picture may be drawn, whose key draws it and whose usage counts it; the
    // page's workspace only receives the cover and the announcement.
    const billingWorkspaceId = payload.billingWorkspaceId ?? payload.workspaceId;
    const settings = await dependencies.settings(billingWorkspaceId);
    const enabled = settings['ai.enabled'] && settings['ai.imageGenerationEnabled'];
    const modelSlug = settings['ai.imageModelSlug'];

    let key: ResolvedAiKey | null;
    try {
      // A person's cover is paid like their chat; an overview page's cover,
      // which nobody asked for in person, by the workspace or the deployment
      // and never by the last editor (issue #406, stage 3).
      key = await dependencies.companionKeyFor(
        billingWorkspaceId,
        payload.requestedBy === 'overview'
          ? {
              purpose: 'image',
              principal: { kind: 'system' },
              policy: sharedInferencePolicy(INFERENCE_POLICIES.image),
            }
          : { purpose: 'image', principal: { kind: 'user', userId: payload.userId } },
      );
    } catch (error: unknown) {
      // A workspace key that cannot be read ends the cover, and the
      // deployment's key does not step in (issue #260, ADR-091). Nothing was
      // asked of a model, so nothing goes into the usage report. With image
      // generation off the honest answer is still that it is off.
      if (error instanceof WorkspaceKeyUnreadableError) {
        logger.warn('Cover refused: the workspace key cannot be read', {
          documentId: payload.documentId,
          reason: error.reason,
        });
        await publish(
          'failed',
          enabled ? { code: 'key_unreadable', reason: error.reason } : { code: 'unavailable' },
        );
        return;
      }
      if (needsOwnKey(error)) {
        await publish('failed', { code: enabled ? 'own_key_required' : 'unavailable' });
        return;
      }
      logger.error('Could not resolve whose key pays for the cover', error, {
        documentId: payload.documentId,
      });
      await publish('failed', { code: 'failed' });
      return;
    }

    // Only a key the workspace or the person brought builds a generator of
    // its own; without one this is the deployment's, cached per slug.
    const generator =
      enabled && key !== null
        ? dependencies.imageGeneratorFor(modelSlug, key.usedOwnKey ? key.apiKey : undefined)
        : null;

    if (generator === null || dependencies.apiClientFor === null) {
      logger.info('Cover generation unavailable', { documentId: payload.documentId });
      await publish('failed', { code: 'unavailable' });
      return;
    }

    // The workspace key is an OpenRouter key; the offline generator spends
    // nobody's money, so it never counts as the workspace's.
    const usedOwnKey = key !== null && key.usedOwnKey && generator.provider === 'openrouter';
    const billing = pictureBilling(generator.provider, key);
    const apiClient = dependencies.apiClientFor(payload.userId);
    const startedAt = new Date();
    let usage: AiUsage | null = null;
    const record = (outcome: Pick<ImageRunRecord, 'status' | 'errorCode' | 'diagnosis'>) =>
      dependencies.recordImageRun({
        workspaceId: billingWorkspaceId,
        documentId: payload.documentId,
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
        timeoutMs: settings['ai.timeoutMs'],
        correlationId: payload.correlationId,
      });
      usage = image.usage;

      const summary = await apiClient.upload({
        path: `/api/documents/${payload.documentId}/cover`,
        filename: 'titelbild.png',
        // The API sniffs the real type from the magic bytes anyway; naming the
        // model's own claim here only helps the multipart parser.
        contentType: image.mimeType,
        bytes: image.data,
        responseSchema: documentSummarySchema,
      });

      logger.info('Cover generated', {
        documentId: payload.documentId,
        model: image.model,
        byteSize: image.data.byteLength,
        attachmentId: summary.coverAttachmentId,
        usedOwnKey,
      });
      await record({ status: 'COMPLETED', errorCode: null, diagnosis: null });
      await publish('ready', null);
    } catch (error) {
      logger.error('Cover generation failed', error, {
        documentId: payload.documentId,
        model: generator.model,
        correlationId: payload.correlationId,
        usedOwnKey,
      });
      if (usage === null && error instanceof AiImageEmptyError) usage = error.usage;
      const failure = coverFailure(error, generator.model, usedOwnKey);
      await record({
        status: failure.status,
        errorCode: failure.errorCode,
        diagnosis: failure.diagnosis,
      });
      await publish('failed', failure.detail);
    }
  };
}
