import { type ProviderRouting } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { type OnCharge } from './charged';
import { ChatCompletionsProvider } from './chat-completions-provider';
import { withFallback } from './fallback-provider';
import {
  type ImageGenerator,
  MockImageGenerator,
  OpenRouterImageGenerator,
} from './image-generator';
import { MockAiProvider } from './mock-provider';
import { OpenRouterProvider } from './openrouter-provider';
import { type AiOpsObserver, type AiProvider } from './provider';
import { PROVIDER_PRESETS, type ProviderPresetId } from './provider-presets';
import { VisionPreprocessor } from './vision-preprocessor';

export type AiProviderId = 'mock' | 'openrouter';

export interface CreateProviderOptions {
  providerId: AiProviderId;
  logger: Logger;
  appUrl: string;
  openRouter?: { apiKey: string; baseUrl: string; defaultModel?: string };
  /** The provider preferences for one model (issue #135, ADR-063). See `OpenRouterProviderOptions`. */
  providerRoutingFor?: (model: string) => Promise<ProviderRouting>;
  /** Told about models refused and answered (issue #385). */
  ops?: AiOpsObserver;
}

/**
 * Resolves the configured provider.
 *
 * `mock` is the default and the only provider enabled in this version.
 */
export function createAiProvider(options: CreateProviderOptions): AiProvider {
  if (options.providerId === 'openrouter') {
    return new OpenRouterProvider({
      apiKey: options.openRouter?.apiKey ?? '',
      baseUrl: options.openRouter?.baseUrl ?? 'https://openrouter.ai/api/v1',
      defaultModel: options.openRouter?.defaultModel,
      logger: options.logger,
      appUrl: options.appUrl,
      ...(options.providerRoutingFor === undefined
        ? {}
        : { providerRoutingFor: options.providerRoutingFor }),
      ...(options.ops === undefined ? {} : { ops: options.ops }),
    });
  }
  return new MockAiProvider();
}

/**
 * The provider for one checked preset (issue #187), on its fixed address.
 *
 * An empty key builds a provider that refuses every call, the same gate as
 * OpenRouter's: a model registered for a preset whose key is missing fails
 * closed rather than reaching for somebody else's account.
 */
export function createPresetProvider(input: {
  presetId: ProviderPresetId;
  apiKey: string;
  logger: Logger;
  appUrl: string;
  ops?: AiOpsObserver;
}): AiProvider {
  const preset = PROVIDER_PRESETS[input.presetId];
  return new ChatCompletionsProvider(preset.dialect, {
    apiKey: input.apiKey,
    baseUrl: preset.baseUrl,
    logger: input.logger,
    appUrl: input.appUrl,
    ...(input.ops === undefined ? {} : { ops: input.ops }),
  });
}

/**
 * A preset's provider as a deployment runs it: on its own key, and handing a
 * refused turn to `fallback` (the same model on OpenRouter) only when
 * `fallbackEnabled` says the deployment switched `ai.subscriptionFallback` on.
 */
export async function createPresetProviderWithFallback(input: {
  presetId: ProviderPresetId;
  apiKey: string;
  fallback: AiProvider;
  fallbackEnabled: () => Promise<boolean>;
  logger: Logger;
  appUrl: string;
  ops?: AiOpsObserver;
}): Promise<AiProvider> {
  const primary = createPresetProvider(input);
  if (!(await input.fallbackEnabled())) return primary;
  const equivalents = PROVIDER_PRESETS[input.presetId].openRouterEquivalents;
  return withFallback(primary, input.fallback, {
    logger: input.logger,
    modelFor: (model) => (model === undefined ? null : (equivalents[model] ?? null)),
    ...(input.ops === undefined ? {} : { ops: input.ops }),
  });
}

export interface CreateVisionPreprocessorOptions {
  logger: Logger;
  appUrl: string;
  apiKey: string;
  baseUrl: string;
  /** No model configured means "skip vision preprocessing". */
  model?: string;
  /** Told what each description used (issue #462). */
  onCharge?: OnCharge;
}

/**
 * Resolves the configured vision preprocessor, or `null` when unconfigured.
 *
 * Mirrors `OpenRouterProvider`'s own safety gate: without both a model and an
 * API key this can never silently start making paid calls. Callers must treat
 * `null` as "skip preprocessing", not as an error.
 */
export function createVisionPreprocessor(
  options: CreateVisionPreprocessorOptions,
): VisionPreprocessor | null {
  if (options.apiKey.length === 0 || options.model === undefined || options.model.length === 0) {
    return null;
  }
  return new VisionPreprocessor({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    model: options.model,
    appUrl: options.appUrl,
    logger: options.logger,
    ...(options.onCharge === undefined ? {} : { onCharge: options.onCharge }),
  });
}

export interface CreateImageGeneratorOptions {
  providerId: AiProviderId;
  logger: Logger;
  appUrl: string;
  apiKey: string;
  baseUrl: string;
  /** Image-capable model. No model configured means "no image generation". */
  model?: string | null;
}

/**
 * Resolves the configured image generator, or `null` when unconfigured.
 *
 * Same safety gate as `createVisionPreprocessor`: without both a model and an
 * API key this can never silently start making paid calls, and `null` means
 * "the feature is off", not "something broke". A deployment on the mock
 * provider always gets the offline generator, so covers can be generated
 * without an account.
 */
export function createImageGenerator(options: CreateImageGeneratorOptions): ImageGenerator | null {
  if (options.providerId === 'mock') return new MockImageGenerator();
  if (
    options.apiKey.length === 0 ||
    options.model === undefined ||
    options.model === null ||
    options.model.length === 0
  ) {
    return null;
  }
  return new OpenRouterImageGenerator({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    model: options.model,
    appUrl: options.appUrl,
    logger: options.logger,
  });
}

// PDF text extraction (D6) is wired directly from `createPdfTextExtractor` in
// `pdf-text.ts` -- it already has the exact "null when apiKey/model are
// unconfigured" seam this file gives `createVisionPreprocessor`, so wrapping it
// again here would only duplicate the function. `createVisionPreprocessor`
// above already takes `model` per call (not closed over the env value), which
// is what lets the worker pass a per-run companion model; the same is true of
// `createPdfTextExtractor`.
