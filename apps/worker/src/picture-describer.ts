import { needsOwnKey } from './ai-key';
import { type AttachmentTextDependencies } from './processors/attachment-text';
import { type WorkerRuntime } from './runtime';

/**
 * Who describes a picture on a page for the search (issue #463): the same
 * connection and purpose as reading a file. `null` when nobody may pay for
 * this workspace; the picture is then asked about again later (issue #418).
 */
export function pictureDescriber(
  runtime: Pick<WorkerRuntime, 'aiKeyFor' | 'visionPreprocessorFor'>,
): AttachmentTextDependencies['describePicture'] {
  return async (workspaceId, correlationId) => {
    const key = await runtime
      .aiKeyFor(workspaceId, { purpose: 'extraction', principal: { kind: 'system' } })
      .catch((error: unknown) => {
        if (needsOwnKey(error)) return null;
        throw error;
      });
    const vision = key === null ? null : runtime.visionPreprocessorFor(null, key.apiKey);
    if (vision === null) return null;
    return {
      model: vision.model,
      describe: (image, label, language) =>
        vision.describeImage({
          data: Buffer.from(image.data, 'base64'),
          mimeType: image.mimeType,
          label,
          language,
          correlationId,
          timeoutMs: 30_000,
        }),
    };
  };
}
