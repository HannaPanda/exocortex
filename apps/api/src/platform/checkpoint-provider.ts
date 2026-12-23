import {
  type AiProvider,
  chargedProvider,
  createAiProvider,
  createProviderRoutingResolver,
  routeByModelWithKeys,
} from '@exocortex/ai';
import { resolveBackgroundSecret } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type AiSideUsageTally,
  chargeTo,
  createOpsRecorder,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type SettingsService } from './settings.service';

/** The provider of the checkpoint summary for one memory area. */
export type CheckpointProviderFor = (workspaceId: string | null) => AiProvider;

/**
 * The only model call the API makes is the checkpoint summary, work nobody
 * asks for in person: the deployment's connection pays, or the memory area's
 * own where the deployment's key may not be used (issue #418), chosen by the
 * resolver as `system` on every call (issue #406, stage 3). The registry row
 * decides who serves its model (#187); Synthetic has no deployment connection,
 * so it is refused.
 */
export function createCheckpointProviders(
  env: ApiEnv,
  logger: Logger,
  prisma: PrismaClient,
  settings: SettingsService,
  sideUsage: AiSideUsageTally,
): CheckpointProviderFor {
  // The same observer the worker hands its providers (issue #385): a
  // checkpoint summary refused or rerouted counts like any other turn.
  const ops = createOpsRecorder(prisma, (what, error) => {
    logger.warn('Could not record an operational event', {
      what,
      reason: error instanceof Error ? error.message : String(error),
    });
  });
  // The same preferences the worker sends (ADR-063): a checkpoint summary is
  // an OpenRouter request like any other.
  const providerRoutingFor = createProviderRoutingResolver({
    readGlobal: async () => (await settings.get())['ai.providerRouting'],
    readOverride: async (slug) =>
      (await prisma.aiModel.findUnique({ where: { slug }, select: { providerRouting: true } }))
        ?.providerRouting ?? null,
  });
  const openRouterFor = (apiKey: string): AiProvider =>
    createAiProvider({
      providerId: env.AI_PROVIDER,
      logger,
      appUrl: env.APP_URL,
      ops,
      openRouter: {
        apiKey,
        baseUrl: env.OPENROUTER_BASE_URL,
        defaultModel: env.OPENROUTER_DEFAULT_MODEL,
      },
      providerRoutingFor,
    });
  const base = openRouterFor(env.OPENROUTER_API_KEY ?? '');
  const environment = {
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    CLINE_API_KEY: env.CLINE_API_KEY,
  };

  return (workspaceId) => {
    // Built per call, because only the call knows whose key it was paid with.
    const forOneCall = (): AiProvider => {
      let ownKey = false;
      const routed = routeByModelWithKeys({
        base,
        providerOf: async (slug) =>
          (await prisma.aiModel.findUnique({ where: { slug }, select: { provider: true } }))
            ?.provider ?? null,
        keyFor: async (provider) => {
          const secret = await resolveBackgroundSecret(prisma, {
            purpose: 'checkpoint',
            provider,
            workspaceId,
            environment,
            credentialKey: env.CREDENTIAL_ENCRYPTION_KEY,
          });
          ownKey = secret.ownKey;
          return { apiKey: secret.apiKey, personal: false };
        },
        openRouterFor,
        fallbackEnabled: async () => (await settings.get())['ai.subscriptionFallback'],
        logger,
        appUrl: env.APP_URL,
        ops,
      });
      return chargedProvider(routed, (figures) =>
        chargeTo(sideUsage)('checkpoint', ownKey)(figures),
      );
    };
    return {
      id: base.id,
      capabilities: base.capabilities,
      generate: (request) => forOneCall().generate(request),
      stream: (request) => forOneCall().stream(request),
    };
  };
}
