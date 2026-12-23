import {
  createAnydocExtractor,
  createImageGenerator,
  createOptionalDoclingPdfExtractor,
  createPdfDocumentInfoReader,
  createPdfTextExtractor,
  createVisionPreprocessor,
  type DocumentTextExtractor,
  type ImageGenerator,
  type PdfDocumentInfoReader,
  type VisionPreprocessor,
} from '@exocortex/ai';
import { type WorkerEnv } from '@exocortex/config';
import { type Settings } from '@exocortex/contracts';
import { type AiSideCharge } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { billingOf, needsOwnKey, type ResolvedAiKey, type RunBilling } from './ai-key';
import { hostedPdfWanted, type PdfEngine } from './pdf-engine';

/**
 * The pieces that turn a file or a prompt into something a model produced:
 * image generation, the vision companions, the PDF text chain and the local
 * office converter.
 *
 * All but the last are cached or built once and have a "not configured" answer
 * rather than an exception, because a deployment is allowed to run without a
 * Docling container or an image model. The office converter has no such answer
 * because it has nothing to configure: it is a library, and it is either
 * installed or the import fails.
 */
export function createMediaFactories(
  env: WorkerEnv,
  logger: Logger,
  charge: AiSideCharge,
  /** Who pays for the hosted PDF reader of one workspace's file, resolved per call as `system`. */
  extractionKey: (workspaceId: string) => Promise<ResolvedAiKey>,
): {
  imageGeneratorFor: (modelSlug: string | null, apiKey?: string) => ImageGenerator | null;
  visionPreprocessorFor: (modelSlug: string | null, apiKey?: string) => VisionPreprocessor | null;
  pdfDocumentInfo: PdfDocumentInfoReader;
  pdfExtractorChain: (settings: Settings, workspaceId: string) => Promise<readonly PdfEngine[]>;
  officeExtractor: DocumentTextExtractor;
} {
  // Image generation: the model comes from the settings, so an admin can point
  // it at a different one without a restart; the generators are cached per slug
  // exactly like the vision companions below. A picture a workspace pays for
  // with its own key (issue #252) gets a generator of its own, uncached for the
  // same reason as the vision companion's: the cache is keyed by model, not by
  // secret.
  const imageGeneratorCache = new Map<string, ImageGenerator | null>();
  const imageGeneratorFor = (modelSlug: string | null, apiKey?: string): ImageGenerator | null => {
    if (apiKey !== undefined && apiKey !== (env.OPENROUTER_API_KEY ?? '')) {
      return createImageGenerator({
        providerId: env.AI_PROVIDER,
        logger,
        appUrl: env.APP_URL,
        apiKey,
        baseUrl: env.OPENROUTER_BASE_URL,
        model: modelSlug,
      });
    }
    const cacheKey = modelSlug ?? '';
    if (!imageGeneratorCache.has(cacheKey)) {
      imageGeneratorCache.set(
        cacheKey,
        createImageGenerator({
          providerId: env.AI_PROVIDER,
          logger,
          appUrl: env.APP_URL,
          apiKey: env.OPENROUTER_API_KEY ?? '',
          baseUrl: env.OPENROUTER_BASE_URL,
          model: modelSlug,
        }),
      );
    }
    return imageGeneratorCache.get(cacheKey) ?? null;
  };

  // Vision companions (ADR-012): a per-model factory, cached, so a run can pass
  // its own companion slug (conversation override, or the model row's admin
  // default) instead of only ever the one env-configured model.
  const visionPreprocessorCache = new Map<string, VisionPreprocessor | null>();
  const visionPreprocessorFor = (
    modelSlug: string | null,
    apiKey?: string,
  ): VisionPreprocessor | null => {
    const effectiveModel = modelSlug ?? env.OPENROUTER_VISION_MODEL;
    const cacheKey = effectiveModel ?? '';
    // A run that pays with its own key gets its own preprocessor. Not cached:
    // the cache is keyed by model, and holding secrets in it would either leak
    // one workspace's key into another's call or need the key in the cache key.
    if (apiKey !== undefined && apiKey !== (env.OPENROUTER_API_KEY ?? '')) {
      return createVisionPreprocessor({
        logger,
        appUrl: env.APP_URL,
        apiKey,
        baseUrl: env.OPENROUTER_BASE_URL,
        model: effectiveModel,
        onCharge: charge('vision', true),
      });
    }
    if (!visionPreprocessorCache.has(cacheKey)) {
      visionPreprocessorCache.set(
        cacheKey,
        createVisionPreprocessor({
          logger,
          appUrl: env.APP_URL,
          apiKey: env.OPENROUTER_API_KEY ?? '',
          baseUrl: env.OPENROUTER_BASE_URL,
          model: effectiveModel,
          onCharge: charge('vision', false),
        }),
      );
    }
    return visionPreprocessorCache.get(cacheKey) ?? null;
  };

  // The PDF's own metadata dictionary, read locally from the file. Not an
  // engine and not part of the chain below: it produces no text, and it must
  // stay independent of which engine does, so that choosing the free local
  // engine does not cost the title, the author and the dates.
  const pdfDocumentInfo = createPdfDocumentInfoReader({ logger });

  // PDF text extraction (D6): built once at boot from the main driver model --
  // the OpenRouter file-parser plugin works with any model, so the deployment
  // does not need a dedicated env var for it. `ai.pdfExtractionModelSlug`
  // (DB-configurable) is not yet wired here: doing so would mean rebuilding the
  // extractor per job the way `visionPreprocessorFor` does, which is a
  // reasonable follow-up but out of scope for tonight (see docs/ai-architecture.md).
  //
  // The key is the resolver's answer for the file's workspace at the moment of
  // the call, so a connection switched off stops the paid reader too. Asked
  // once before the chain is built as well: with nobody to pay the reader is
  // not in it, instead of failing for a day like an engine that is down
  // (issue #418).
  const hostedReaderWith = (apiKey: string): DocumentTextExtractor | null =>
    createPdfTextExtractor({
      apiKey,
      baseUrl: env.OPENROUTER_BASE_URL,
      model: env.OPENROUTER_DEFAULT_MODEL,
      appUrl: env.APP_URL,
      logger,
    });
  const hostedPdfReader = async (workspaceId: string): Promise<PdfEngine | null> => {
    if (hostedReaderWith('unset') === null) return null;
    try {
      const { apiKey } = await extractionKey(workspaceId);
      if (apiKey.length === 0) return null;
    } catch (error: unknown) {
      if (needsOwnKey(error)) return null;
      // Any other refusal is a fault, which the file waits out as before.
    }
    let billing: RunBilling | null = null;
    return {
      paidBy: () => billing,
      async extract(input) {
        const key = await extractionKey(workspaceId);
        const reader = hostedReaderWith(key.apiKey);
        if (reader === null) throw new Error('No key may pay for the hosted PDF reader');
        billing = billingOf(key.connection);
        return reader.extract(input);
      },
    };
  };

  // Local Docling instance. Null unless DOCLING_BASE_URL is set, which is what
  // keeps the ~7.7 GB container optional for a deployment that does not need OCR.
  const doclingPdfExtractor = createOptionalDoclingPdfExtractor({
    baseUrl: env.DOCLING_BASE_URL,
    logger,
  });

  /**
   * Engines to try, in order, for one PDF.
   *
   * The setting names the primary; the other engine backs it up, in either
   * direction. The symmetry matters both ways: Docling first needs the hosted
   * engine for the day the container is down, and OpenRouter first needs
   * Docling for every scan.
   *
   * Both factories return null when their side is unconfigured, and an empty
   * chain is how the processor learns that PDF extraction is unavailable -- so
   * a deployment with neither says so plainly instead of failing per document.
   */
  const pdfExtractorChain = async (
    settings: Settings,
    workspaceId: string,
  ): Promise<readonly PdfEngine[]> => {
    // The hosted reader sends the file to OpenRouter: not for a workspace
    // that does not allow OpenRouter to see its content (issue #406, stage 4).
    const hosted =
      settings['ai.providerOpenrouterAllowed'] && hostedPdfWanted(settings)
        ? await hostedPdfReader(workspaceId)
        : null;
    const [primary, fallback] =
      settings['ai.pdfExtractor'] === 'openrouter'
        ? [hosted, doclingPdfExtractor]
        : [doclingPdfExtractor, hosted];
    const chain: PdfEngine[] = [];
    if (primary !== null) chain.push(primary);
    if (settings['ai.pdfExtractorFallbackEnabled'] && fallback !== null) chain.push(fallback);
    return chain;
  };

  // No configuration seam of its own: the converter is a library call with
  // no endpoint and no key, so the only question a deployment gets to answer
  // is `ai.officeExtractionEnabled`, and the processor asks that one.
  const officeExtractor = createAnydocExtractor({ logger });

  return {
    imageGeneratorFor,
    visionPreprocessorFor,
    pdfDocumentInfo,
    pdfExtractorChain,
    officeExtractor,
  };
}
