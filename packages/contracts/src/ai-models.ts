import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';
import { providerRoutingOverrideSchema } from './provider-routing';

export const aiReasoningLevelSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);
export type AiReasoningLevel = z.infer<typeof aiReasoningLevelSchema>;

export const aiModelSchema = z.object({
  id: idSchema,
  slug: z.string(),
  provider: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  contextWindowTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive().nullable(),
  supportsVision: z.boolean(),
  supportsTools: z.boolean(),
  reasoningLevels: z.array(aiReasoningLevelSchema),
  inputMicroUsdPerMTok: z.number().int().nonnegative(),
  outputMicroUsdPerMTok: z.number().int().nonnegative(),
  /** Slug of the vision companion, resolved from the relation. */
  visionCompanionSlug: z.string().nullable(),
  /**
   * For a `~vendor/model-latest` alias: the model it currently resolves to
   * (ADR-032). `null` for an ordinary model, which is its own target.
   */
  aliasTargetSlug: z.string().nullable(),
  /**
   * This model's override of the setting `ai.providerRouting` (issue #135,
   * ADR-063). Only the keys it names replace the global ones; `null` inherits
   * the setting as it is.
   */
  providerRouting: providerRoutingOverrideSchema.nullable(),
  enabled: z.boolean(),
  sortOrder: z.number().int(),
  syncedAt: isoDateTimeSchema.nullable(),
  /**
   * Since when no provider has been left to serve this model (issue #385):
   * set by a request refused for that reason, cleared by the next answer.
   * `null` while it answers. Absent from older answers.
   */
  unavailableSince: isoDateTimeSchema.nullable().optional(),
});
export type AiModel = z.infer<typeof aiModelSchema>;

export const aiModelListResponseSchema = z.object({
  models: z.array(aiModelSchema),
  /** Slug the server would use when a request omits `model`. */
  defaultModelSlug: z.string().nullable(),
});
export type AiModelListResponse = z.infer<typeof aiModelListResponseSchema>;

/**
 * What a registry row's `provider` may name (issue #187): OpenRouter, the
 * offline mock, and every checked subscription preset in
 * `packages/ai/src/provider-presets.ts`. A test there keeps the two in step.
 */
export const AI_MODEL_PROVIDERS = ['openrouter', 'cline', 'synthetic', 'mock'] as const;
export const aiModelProviderSchema = z.enum(AI_MODEL_PROVIDERS);
export type AiModelProvider = z.infer<typeof aiModelProviderSchema>;

export const createAiModelRequestSchema = aiModelSchema
  .omit({ id: true, syncedAt: true, aliasTargetSlug: true, unavailableSince: true })
  .extend({ provider: aiModelProviderSchema })
  .partial({
    provider: true,
    description: true,
    enabled: true,
    sortOrder: true,
    visionCompanionSlug: true,
    reasoningLevels: true,
    maxOutputTokens: true,
    providerRouting: true,
  });
export type CreateAiModelRequest = z.infer<typeof createAiModelRequestSchema>;

export const updateAiModelRequestSchema = createAiModelRequestSchema.partial();
export type UpdateAiModelRequest = z.infer<typeof updateAiModelRequestSchema>;

/**
 * One provider's offer for one model (ADR-032).
 *
 * Admin-only: it exists to debug routing ("why did that request not go to the
 * big provider"), and it is the only place the endpoint differences are
 * visible at all.
 */
export const aiModelEndpointSchema = z.object({
  /** The key OpenRouter accepts in `provider.only`, e.g. `reka/fp8`. */
  providerKey: z.string(),
  providerName: z.string(),
  contextWindowTokens: z.number().int().nonnegative(),
  maxPromptTokens: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  inputMicroUsdPerMTok: z.number().int().nonnegative(),
  outputMicroUsdPerMTok: z.number().int().nonnegative(),
  supportsTools: z.boolean(),
  supportsReasoningEffort: z.boolean(),
  quantization: z.string().nullable(),
  updatedAt: isoDateTimeSchema,
});
export type AiModelEndpoint = z.infer<typeof aiModelEndpointSchema>;

export const aiModelEndpointListResponseSchema = z.object({
  endpoints: z.array(aiModelEndpointSchema),
  /** The model these endpoints describe: the alias' target, or the model itself. */
  targetSlug: z.string().nullable(),
  /** `null` when no snapshot was ever taken; an old date means stale, not wrong. */
  syncedAt: isoDateTimeSchema.nullable(),
});
export type AiModelEndpointListResponse = z.infer<typeof aiModelEndpointListResponseSchema>;

export const syncAiModelsRequestSchema = z.object({
  /** Restrict the sync to these slugs. Empty syncs every registry row. */
  slugs: z.array(z.string().trim().min(1).max(120)).max(100).default([]),
  /** Add slugs the registry does not know yet instead of only refreshing. */
  addMissing: z.boolean().default(false),
});
export type SyncAiModelsRequest = z.infer<typeof syncAiModelsRequestSchema>;

/**
 * One model the provider currently offers, mapped onto the registry's shape.
 *
 * The catalogue exists so a model can be registered by picking it instead of by
 * typing ten fields that the provider already knows.
 */
export const aiModelCatalogEntrySchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  /**
   * The model an alias entry (`~z-ai/glm-latest`) currently resolves to, `null`
   * for an ordinary one. The figures above then describe the target, not the
   * alias row: that row carries the cheapest endpoint's numbers.
   */
  aliasTargetSlug: z.string().nullable(),
  contextWindowTokens: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().positive().nullable(),
  supportsVision: z.boolean(),
  supportsTools: z.boolean(),
  reasoningLevels: z.array(aiReasoningLevelSchema),
  inputMicroUsdPerMTok: z.number().int().nonnegative(),
  outputMicroUsdPerMTok: z.number().int().nonnegative(),
  /** True when the registry already has a row for this slug, enabled or not. */
  registered: z.boolean(),
});
export type AiModelCatalogEntry = z.infer<typeof aiModelCatalogEntrySchema>;

/**
 * What a catalogue model produces (issue #171). `text` is the chat models the
 * registry holds; `embeddings` and `image` are the raw OpenRouter slugs that
 * `search.embeddingModelSlug` and `ai.imageModelSlug` name, which the registry
 * never sees.
 */
export const aiModelCatalogOutputSchema = z.enum(['text', 'embeddings', 'image']);
export type AiModelCatalogOutput = z.infer<typeof aiModelCatalogOutputSchema>;

export const aiModelCatalogQuerySchema = z.object({
  output: aiModelCatalogOutputSchema.default('text'),
});
export type AiModelCatalogQuery = z.infer<typeof aiModelCatalogQuerySchema>;

/**
 * Embedding models that answer a request for 1536 dimensions with exactly
 * 1536, which is what `document_embedding.embedding` holds (issue #171).
 *
 * The catalogue does not report an output length, so this list is the
 * measurement: every OpenRouter embedding model was asked once with
 * `dimensions: 1536`, the way the provider adapter asks, on 2026-10-13. Left
 * out are the ones that refuse the parameter (`text-embedding-ada-002`,
 * natively 1536 but not on request), cap it lower or answer with another
 * length, and the `:batch` variants, which `/embeddings` does not serve. A
 * model added here has to have been measured the same way.
 */
/**
 * Embedding models for the deployment's own server (ADR-146), offered whether
 * or not it runs one: the setting may be prepared first.
 */
export const LOCAL_EMBEDDING_MODELS: readonly string[] = [
  'local/embeddinggemma-2:270m',
  'local/embeddinggemma-2:270m@512',
  'local/embeddinggemma-2:270m@256',
];

export const EMBEDDING_MODELS_FITTING_COLUMN: readonly string[] = [
  'google/gemini-embedding-001',
  'google/gemini-embedding-2',
  'google/gemini-embedding-2-preview',
  'nvidia/llama-nemotron-embed-vl-1b-v2:free',
  'openai/text-embedding-3-large',
  'openai/text-embedding-3-small',
  'perplexity/pplx-embed-v1-4b',
  'qwen/qwen3-embedding-4b',
  'qwen/qwen3-embedding-8b',
];

export const aiModelCatalogResponseSchema = z.object({
  entries: z.array(aiModelCatalogEntrySchema),
  /** When the provider list behind this answer was fetched. */
  fetchedAt: isoDateTimeSchema,
});
export type AiModelCatalogResponse = z.infer<typeof aiModelCatalogResponseSchema>;

export const addAiModelsFromCatalogRequestSchema = z.object({
  slugs: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  /** Whether the new rows appear in the picker right away. */
  enabled: z.boolean().default(true),
});
export type AddAiModelsFromCatalogRequest = z.infer<typeof addAiModelsFromCatalogRequestSchema>;

export const addAiModelsFromCatalogResponseSchema = z.object({
  added: z.array(aiModelSchema),
  /** Slugs the registry already knew, or that the provider no longer offers. */
  skipped: z.array(z.string()),
});
export type AddAiModelsFromCatalogResponse = z.infer<typeof addAiModelsFromCatalogResponseSchema>;

export const syncAiModelsResponseSchema = z.object({
  updated: z.array(z.string()),
  added: z.array(z.string()),
  disabled: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
});
export type SyncAiModelsResponse = z.infer<typeof syncAiModelsResponseSchema>;

/** Ascending strength of the thinking levels. `none` is the floor. */
export const REASONING_LEVEL_RANK: Record<AiReasoningLevel, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

/**
 * Clamps a requested thinking level to what a model actually offers.
 *
 * Shared by the API (which decides what the provider is asked for) and the
 * browser (which decides what the picker shows): a remembered `high` must not
 * appear as the selected value on a model that cannot think at all.
 *
 * The answer is always a level the model offers. It moves down to the nearest
 * offered level first, and up only when there is nothing below: a model whose
 * reasoning is mandatory offers no `none`, and sending it `none` anyway is a
 * 400 rather than a run (issue #213). Only a model offering nothing at all
 * gets `none`.
 */
export function clampReasoningLevel(
  available: readonly AiReasoningLevel[],
  requested: AiReasoningLevel,
): AiReasoningLevel {
  if (available.includes(requested)) return requested;

  const requestedRank = REASONING_LEVEL_RANK[requested];
  let below: AiReasoningLevel | null = null;
  let above: AiReasoningLevel | null = null;
  for (const level of available) {
    const rank = REASONING_LEVEL_RANK[level];
    if (rank <= requestedRank) {
      if (below === null || rank > REASONING_LEVEL_RANK[below]) below = level;
    } else if (above === null || rank < REASONING_LEVEL_RANK[above]) {
      above = level;
    }
  }
  return below ?? above ?? 'none';
}

/**
 * Display names for the vendors whose spelling is not a capitalisation of their
 * slug segment. Everything else goes through `titleCaseVendor`, so an unknown
 * vendor still reads as a name instead of a slug fragment.
 */
const VENDOR_LABELS: Record<string, string> = {
  ai21: 'AI21 Labs',
  'meta-llama': 'Meta',
  mistralai: 'Mistral AI',
  moonshotai: 'Moonshot AI',
  nousresearch: 'Nous Research',
  nvidia: 'NVIDIA',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  'x-ai': 'xAI',
  'z-ai': 'Z.ai',
};

function titleCaseVendor(vendor: string): string {
  return vendor
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * The vendor segment of a model slug: `openai/gpt-5` is served by OpenRouter but
 * made by OpenAI, and that is the distinction a picker groups by.
 *
 * Deliberately derived rather than stored. `AiModel.provider` already means
 * something else (which provider serves the model, `openrouter` or `mock`), and
 * a second column would be one more field to fill in by hand -- the thing this
 * is meant to save. A slug without a `/` is its own vendor.
 */
export function aiModelVendor(slug: string): string {
  const separatorIndex = slug.indexOf('/');
  return separatorIndex === -1 ? slug : slug.slice(0, separatorIndex);
}

/** The vendor's name as a human writes it. */
export function aiModelVendorLabel(slug: string): string {
  const vendor = aiModelVendor(slug);
  return VENDOR_LABELS[vendor] ?? titleCaseVendor(vendor);
}

/**
 * Groups models by vendor, keeping the order the caller passed in: the registry
 * is sorted by `sortOrder`, and a group appears where its first model does.
 */
export function groupAiModelsByVendor<TModel extends { slug: string }>(
  models: readonly TModel[],
): { vendor: string; label: string; models: TModel[] }[] {
  const groups = new Map<string, { vendor: string; label: string; models: TModel[] }>();
  for (const model of models) {
    const vendor = aiModelVendor(model.slug);
    const group = groups.get(vendor);
    if (group === undefined) {
      groups.set(vendor, { vendor, label: aiModelVendorLabel(model.slug), models: [model] });
      continue;
    }
    group.models.push(model);
  }
  return [...groups.values()];
}
