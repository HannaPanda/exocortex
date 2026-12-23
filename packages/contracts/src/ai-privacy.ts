import { z } from 'zod';

import { aiConnectionProviderSchema } from './ai-connections';
import {
  AI_CONNECTION_PROVIDERS,
  type AiConnectionProvider,
  type ProviderAllowlist,
} from './inference-connections';
import { idSchema } from './primitives';
import { type SettingKey, type Settings } from './settings';

/**
 * Which AI providers may see what (issue #406, stage 4, ADR-129; Johanna's
 * decision of 2026-12-17).
 *
 * There is no setting per purpose. A workspace's own connection is released
 * for purposes, and that release stays the workspace's key policy. What this
 * adds is a list of providers on two levels that hold together:
 *
 * - a person's own (`User.aiProviderAllowlist`): which providers may see what
 *   they ask for;
 * - a workspace's (`ai.provider*Allowed`, one switch per provider, ADR-023):
 *   which providers may see the workspace's content. A workspace may switch a
 *   provider off, never on against the deployment.
 *
 * Nothing set means every provider, which is how every deployment ran before.
 * The resolver asks both lists on every call; a provider either refuses stops
 * the call with a diagnosis and is never swapped for another provider.
 */

/** The workspace switch for each provider. A new provider adds one here and in the settings schema. */
export const PROVIDER_ALLOW_SETTINGS = {
  openrouter: 'ai.providerOpenrouterAllowed',
  synthetic: 'ai.providerSyntheticAllowed',
  cline: 'ai.providerClineAllowed',
  elevenlabs: 'ai.providerElevenlabsAllowed',
} as const satisfies Record<AiConnectionProvider, SettingKey>;

export type ProviderAllowSettingKey = (typeof PROVIDER_ALLOW_SETTINGS)[AiConnectionProvider];

/**
 * The providers a workspace allows, read off its resolved settings; `null`
 * when it allows every one, so an unchanged workspace adds no list at all.
 */
export function workspaceProviderAllowlist(
  settings: Pick<Settings, ProviderAllowSettingKey>,
): readonly AiConnectionProvider[] | null {
  const allowed = AI_CONNECTION_PROVIDERS.filter(
    (provider) => settings[PROVIDER_ALLOW_SETTINGS[provider]],
  );
  return allowed.length === AI_CONNECTION_PROVIDERS.length ? null : allowed;
}

/** Both lists for one call, from the person's stored list and the workspace's settings. */
export function providerAllowlistOf(input: {
  person: readonly string[] | null;
  workspace: Pick<Settings, ProviderAllowSettingKey> | null;
}): ProviderAllowlist {
  return {
    person: input.person === null || input.person.length === 0 ? null : input.person,
    workspace: input.workspace === null ? null : workspaceProviderAllowlist(input.workspace),
  };
}

/**
 * What a provider says about the data it receives, as somebody read it in
 * its own published terms, with the day it was read. Facts for the person
 * choosing, never legal advice and never a promise: a `null` field is one
 * nobody has read and recorded yet, and the screen says so instead of
 * guessing. A provider that routes on to others (OpenRouter) is described as
 * routing, because what happens to a prompt is then the routed provider's
 * policy (ADR-063 decides which providers are eligible).
 */
export interface ProviderDataProcessing {
  /** Where the provider says it processes requests, as an ISO 3166 code. */
  processingCountry: string | null;
  /** What happens to a prompt after the request, by the provider's own word. */
  promptRetention: 'deleted_after_request' | 'depends_on_routed_provider' | null;
  /** Whether prompts are used for training, by the provider's own word. */
  training: 'no' | 'depends_on_routed_provider' | null;
  /** The day the terms were read (`YYYY-MM-DD`); null when they were not. */
  readOn: string | null;
}

export const AI_PROVIDER_DATA_PROCESSING: Readonly<
  Record<AiConnectionProvider, ProviderDataProcessing>
> = {
  /*
   * Synthetic's privacy policy, read 2026-12-16 for issue #405: API prompts
   * are deleted after the request, not used for training, processed in the
   * United States.
   */
  synthetic: {
    processingCountry: 'US',
    promptRetention: 'deleted_after_request',
    training: 'no',
    readOn: '2026-12-16',
  },
  /*
   * OpenRouter forwards a request to one of the providers serving the model;
   * that provider's terms decide what happens to the prompt. Its own terms
   * have not been read and recorded here yet.
   */
  openrouter: {
    processingCountry: null,
    promptRetention: 'depends_on_routed_provider',
    training: 'depends_on_routed_provider',
    readOn: null,
  },
  /* What the consent says (issue #436) is measured; its terms were not read and recorded. */
  elevenlabs: {
    processingCountry: null,
    promptRetention: null,
    training: null,
    readOn: null,
  },
  /* Cline Pass ends in January 2027 (issue #405); its terms were not recorded. */
  cline: {
    processingCountry: null,
    promptRetention: null,
    training: null,
    readOn: null,
  },
};

export const providerDataProcessingSchema = z.object({
  processingCountry: z.string().nullable(),
  promptRetention: z.enum(['deleted_after_request', 'depends_on_routed_provider']).nullable(),
  training: z.enum(['no', 'depends_on_routed_provider']).nullable(),
  readOn: z.string().nullable(),
});

export const aiPrivacyQuerySchema = z.object({
  /** A workspace the caller is a member of, to read its list beside their own. */
  workspaceId: idSchema.optional(),
});
export type AiPrivacyQuery = z.infer<typeof aiPrivacyQuerySchema>;

export const aiPrivacyResponseSchema = z.object({
  /** The caller's own list; null allows every provider. */
  allowedProviders: z.array(aiConnectionProviderSchema).nullable(),
  /** The workspace's list, when one was asked for; null allows every provider. */
  workspace: z
    .object({
      workspaceId: idSchema,
      allowedProviders: z.array(aiConnectionProviderSchema).nullable(),
      /**
       * Whether the deployment's key may pay for work here (issue #418). With
       * `false` a person's own connection or `workspaceKey` pays, or nothing
       * is sent.
       */
      deploymentKeyAllowed: z.boolean(),
      /** Whether the workspace has an active key of its own. */
      workspaceKey: z.boolean(),
    })
    .nullable(),
  /** Every provider a connection can point at, with what its terms say about the data. */
  providers: z.array(
    z.object({
      provider: aiConnectionProviderSchema,
      dataProcessing: providerDataProcessingSchema,
    }),
  ),
});
export type AiPrivacyResponse = z.infer<typeof aiPrivacyResponseSchema>;

export const setAiPrivacyRequestSchema = z.object({
  /**
   * The providers that may see what the caller asks for, or `null` for every
   * provider. An empty list is refused: it would read as "every provider".
   */
  allowedProviders: z
    .array(aiConnectionProviderSchema)
    .min(1)
    .max(AI_CONNECTION_PROVIDERS.length)
    .refine((list) => new Set(list).size === list.length, { message: 'Name each provider once' })
    .nullable(),
});
export type SetAiPrivacyRequest = z.infer<typeof setAiPrivacyRequestSchema>;
