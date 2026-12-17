import { type Logger } from '@exocortex/logger';

import { type AiGenerateRequest, type AiOpsObserver, type AiProvider } from './provider';
import { isProviderPresetId, type ProviderPresetId } from './provider-presets';
import { createPresetProvider, createPresetProviderWithFallback } from './registry';

export interface ModelRoutingOptions {
  /** OpenRouter (or the mock): who serves every model no preset claims. */
  base: AiProvider;
  /** The registry row's `provider` for a slug, or null when there is no row. */
  providerOf: (slug: string) => Promise<string | null>;
  presetKeys: Readonly<Record<ProviderPresetId, string>>;
  /** Reads `ai.subscriptionFallback` per call, so switching it needs no restart. */
  fallbackEnabled: () => Promise<boolean>;
  logger: Logger;
  appUrl: string;
  /** Told about models refused and answered and turns that fell back (issue #385). */
  ops?: AiOpsObserver;
}

/**
 * A provider that asks the model registry who serves each request (issue #187).
 *
 * The background jobs (memory capture and consolidation, overview pages,
 * automations, the checkpoint summary) take a model slug from a setting and
 * were handed the deployment's OpenRouter provider at boot. Once
 * `ai.defaultModelSlug` names a preset's model, that slug means nothing to
 * OpenRouter; routing here keeps every one of those callers unchanged. An AI
 * run does not come through this: it reads the provider off its own row.
 */
export function routeByModel(options: ModelRoutingOptions): AiProvider {
  const resolve = async (request: AiGenerateRequest): Promise<AiProvider> => {
    if (request.model === undefined) return options.base;
    const providerId = await options.providerOf(request.model);
    if (providerId === null || !isProviderPresetId(providerId)) return options.base;
    return createPresetProviderWithFallback({
      presetId: providerId,
      apiKey: options.presetKeys[providerId],
      fallback: options.base,
      fallbackEnabled: options.fallbackEnabled,
      logger: options.logger,
      appUrl: options.appUrl,
      ...(options.ops === undefined ? {} : { ops: options.ops }),
    });
  };

  return {
    id: options.base.id,
    capabilities: options.base.capabilities,
    async generate(request) {
      return (await resolve(request)).generate(request);
    },
    async *stream(request) {
      yield* (await resolve(request)).stream(request);
    },
  };
}

export interface KeyedModelRoutingOptions {
  /** Only its id and capabilities are read; every request is built per call. */
  base: AiProvider;
  /** The registry row's `provider` for a slug, or null when there is no row. */
  providerOf: (slug: string) => Promise<string | null>;
  /**
   * The key the connection resolver chose for one provider (issue #406,
   * ADR-129), asked again on every request so a connection switched off
   * while a job waited stops it. Throws when no connection may pay.
   * `personal` says it is a person's own connection: their subscription then
   * takes no deployment fallback, and the admins hear nothing of it.
   */
  keyFor: (provider: string) => Promise<{ apiKey: string; personal: boolean }>;
  /** OpenRouter (or the mock) with one key. */
  openRouterFor: (apiKey: string, personal: boolean) => AiProvider;
  /** Reads `ai.subscriptionFallback` per call, so switching it needs no restart. */
  fallbackEnabled: () => Promise<boolean>;
  logger: Logger;
  appUrl: string;
  ops?: AiOpsObserver;
}

/**
 * `routeByModel` with every key resolved per request instead of read from the
 * environment at boot (issue #406, stage 3).
 *
 * What the background jobs and the API's checkpoint summary use: the registry
 * row decides who serves a model, the connection resolver decides whose key
 * pays, and the deployment's subscription fallback (ADR-083) stays the
 * deployment's opt-in, paid by the OpenRouter key the same resolver chooses.
 */
export function routeByModelWithKeys(options: KeyedModelRoutingOptions): AiProvider {
  // The OpenRouter side, resolved only when something asks it: a preset's
  // fallback that never fires never reads a key.
  const openRouter = async (): Promise<AiProvider> => {
    const key = await options.keyFor('openrouter');
    return options.openRouterFor(key.apiKey, key.personal);
  };
  const lazyOpenRouter: AiProvider = {
    id: options.base.id,
    capabilities: options.base.capabilities,
    async generate(request) {
      return (await openRouter()).generate(request);
    },
    async *stream(request) {
      yield* (await openRouter()).stream(request);
    },
  };
  const resolve = async (request: AiGenerateRequest): Promise<AiProvider> => {
    const providerId = request.model === undefined ? null : await options.providerOf(request.model);
    if (providerId === null || !isProviderPresetId(providerId)) return openRouter();
    const key = await options.keyFor(providerId);
    if (key.personal) {
      return createPresetProvider({
        presetId: providerId,
        apiKey: key.apiKey,
        logger: options.logger,
        appUrl: options.appUrl,
      });
    }
    return createPresetProviderWithFallback({
      presetId: providerId,
      apiKey: key.apiKey,
      fallback: lazyOpenRouter,
      fallbackEnabled: options.fallbackEnabled,
      logger: options.logger,
      appUrl: options.appUrl,
      ...(options.ops === undefined ? {} : { ops: options.ops }),
    });
  };

  return {
    id: options.base.id,
    capabilities: options.base.capabilities,
    async generate(request) {
      return (await resolve(request)).generate(request);
    },
    async *stream(request) {
      yield* (await resolve(request)).stream(request);
    },
  };
}

/**
 * A provider that always asks for `model`, whatever the request names (issue
 * #406, stage 3).
 *
 * How a companion of a person's own run degrades when the small model the
 * deployment configured for summaries (an OpenRouter slug) has nobody to
 * serve it: the summary is written by the run's own model on the run's own
 * connection instead of being sent to a provider that does not know the slug,
 * or to somebody else's key.
 */
export function withFixedModel(provider: AiProvider, model: string): AiProvider {
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    generate(request) {
      return provider.generate({ ...request, model });
    },
    stream(request) {
      return provider.stream({ ...request, model });
    },
  };
}
