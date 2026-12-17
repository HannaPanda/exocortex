import { type ChatCompletionsDialect } from './chat-completions-provider';

/**
 * A subscription or alternative endpoint, checked by hand before it is listed
 * here (issue #187).
 *
 * A preset is data, not a class: a fixed HTTPS address, the dialect its
 * answers come in, and the OpenRouter model each of its models corresponds to.
 * The address is never taken from a request or a setting, so a key can only
 * ever travel to the host it was issued by. What a plan costs, how large its
 * quota is and which terms it has are dated facts and live in the Brain page
 * of #187, never in code.
 */
export interface ProviderPreset {
  dialect: ChatCompletionsDialect;
  baseUrl: string;
  /**
   * The OpenRouter slug that serves the same model, for the opt-in fallback
   * (`ai.subscriptionFallback`). A model missing here has no fallback: the
   * run then fails like any other provider refusal.
   */
  openRouterEquivalents: Readonly<Record<string, string>>;
}

/**
 * Cline Pass, measured 2026-10-12: DeepSeek V4.1 Flash served by DeepSeek
 * itself, about 145 tokens/s, cache reads reported and billed at the cache
 * price. Its terms allow scripts, apps and automation explicitly. A streamed
 * answer is plain OpenAI SSE with usage on request; an unstreamed one comes
 * wrapped in `{ "data": …, "success": true }`. Measured 2026-11-27 (issue
 * #223): it takes a picture as an `image_url` data URI on a user message and
 * read the word in it correctly.
 */
const CLINE: ProviderPreset = {
  dialect: {
    id: 'cline',
    label: 'Cline',
    keyName: 'CLINE_API_KEY',
    capabilities: {
      textGeneration: true,
      vision: true,
      toolCalling: true,
      structuredOutput: true,
      streaming: true,
      contextWindowTokens: 200_000,
      usageReporting: true,
      costReporting: true,
      models: [],
      reasoningControl: true,
    },
    providerRouting: false,
    usageRequest: 'stream-options',
    envelope: 'data',
    // Measured 2026-12-13 (issue #392): completion_tokens holds the thinking.
    reasoningTokens: 'included',
    headers: () => ({}),
  },
  baseUrl: 'https://api.cline.bot/api/v1',
  openRouterEquivalents: {
    'cline-pass/deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash',
    // Measured 2026-10-23: Cline answers this slug with the 1017 build.
    'cline-pass/deepseek-v4.1-flash-1017': 'deepseek/deepseek-v4.1-flash-1017',
  },
};

/**
 * Synthetic (issue #405), built from its documentation of 2026-12-16 before
 * any key existed: OpenAI-shaped, no envelope, a bearer key, SSE with usage on
 * request (`stream_options`), tools, `response_format`, pictures as
 * `image_url` and `reasoning_effort` (`low`, `medium`, `high`). Its model ids
 * carry `hf:` and capitals, so the registry slugs map onto them.
 *
 * Only ever a person's own connection (ADR-129): `SYSTEM_CREDENTIAL_REFS` has
 * no entry for it, so the deployment holds no Synthetic key and nobody's run
 * is paid from somebody else's subscription. Its quota is read from
 * `GET /v2/quotas`, which the provider says does not count against the plan.
 *
 * Unmeasured, issue #405 (set conservatively until a key exists):
 * - whether reasoning streams in `delta.reasoning`, as OpenRouter and Cline do
 *   (read if it does; nothing breaks if it does not);
 * - whether `completion_tokens` holds the reasoning tokens (`included`
 *   assumed, as measured for the same model at Cline; the figure is null
 *   unless the provider names reasoning tokens at all);
 * - how a used-up quota or a rate limit answers (a 429 is assumed, which the
 *   personal fallback order handles like any other refusal before the answer);
 * - whether `reasoning_effort` takes `none` (never sent; the rows offer none).
 */
const SYNTHETIC: ProviderPreset = {
  dialect: {
    id: 'synthetic',
    label: 'Synthetic',
    keyName: 'a personal Synthetic connection',
    capabilities: {
      textGeneration: true,
      vision: true,
      toolCalling: true,
      structuredOutput: true,
      streaming: true,
      contextWindowTokens: 524_288,
      usageReporting: true,
      costReporting: false,
      models: [],
      reasoningControl: true,
    },
    providerRouting: false,
    usageRequest: 'stream-options',
    envelope: null,
    // Unmeasured, issue #405: assumed like the same model at Cline (#392).
    reasoningTokens: 'included',
    reasoningRequest: 'reasoning-effort',
    wireModels: {
      'synthetic/deepseek-v4.1-flash-1214': 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
      'synthetic/deepseek-v4.1-flash-1017': 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1017',
    },
    headers: () => ({}),
  },
  baseUrl: 'https://api.synthetic.new/openai/v1',
  openRouterEquivalents: {
    // OpenRouter lists no dated 1214 build; its undated slug points at the
    // newest one. Unmeasured, issue #405: which build answers there.
    'synthetic/deepseek-v4.1-flash-1214': 'deepseek/deepseek-v4.1-flash',
    'synthetic/deepseek-v4.1-flash-1017': 'deepseek/deepseek-v4.1-flash-1017',
  },
};

export const PROVIDER_PRESETS = { cline: CLINE, synthetic: SYNTHETIC } as const;

export type ProviderPresetId = keyof typeof PROVIDER_PRESETS;

export function isProviderPresetId(value: string): value is ProviderPresetId {
  return Object.hasOwn(PROVIDER_PRESETS, value);
}

/**
 * The model a connection of `toProvider` is asked for in place of `model` of
 * `fromProvider`, or `null` when it serves no equivalent (issue #406, stage 2).
 *
 * Used when one of a person's own connections steps in for another on a
 * different provider. OpenRouter is the pivot, because every preset names its
 * OpenRouter equivalents (`openRouterEquivalents`); two presets meet there.
 * The same provider is asked for the same model.
 */
export function equivalentModel(input: {
  model: string;
  fromProvider: string;
  toProvider: string;
}): string | null {
  const { model, fromProvider, toProvider } = input;
  if (fromProvider === toProvider) return model;
  const viaOpenRouter = isProviderPresetId(fromProvider)
    ? (PROVIDER_PRESETS[fromProvider].openRouterEquivalents[model] ?? null)
    : fromProvider === 'openrouter'
      ? model
      : null;
  if (viaOpenRouter === null) return null;
  if (toProvider === 'openrouter') return viaOpenRouter;
  if (!isProviderPresetId(toProvider)) return null;
  const match = Object.entries(PROVIDER_PRESETS[toProvider].openRouterEquivalents).find(
    ([, equivalent]) => equivalent === viaOpenRouter,
  );
  return match === undefined ? null : match[0];
}
