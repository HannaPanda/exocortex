import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';

import {
  type AiProvider,
  chargedProvider,
  createAiProvider,
  createProviderRoutingResolver,
  routeByModelWithKeys,
} from '@exocortex/ai';
import { resolveDeploymentSecret, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  AiSideUsageTally,
  chargeTo,
  createOpsRecorder,
  createPrismaClient,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { createMailerFromEnv, type Mailer } from '@exocortex/mail';
import { QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage, S3ObjectStorage } from '@exocortex/storage';

import { currentConfinedWorkspace, currentPageScopeRestriction } from '../common/correlation';
import { API_ENV, apiEnvProvider, LOGGER, loggerProvider } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';

import {
  AI_DEFAULT_MODEL,
  AI_PROVIDER,
  AI_SIDE_USAGE,
  MAILER,
  OBJECT_STORAGE,
  PRISMA,
  QUEUES,
} from './platform-tokens';
import { SettingsService } from './settings.service';

export { AI_DEFAULT_MODEL, AI_PROVIDER, AI_SIDE_USAGE, MAILER, OBJECT_STORAGE, PRISMA, QUEUES };

/**
 * Owns every long-lived infrastructure connection and closes them again on
 * shutdown, so `SIGTERM` never leaves a dangling database or Redis connection.
 */
@Injectable()
export class PlatformLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(AI_SIDE_USAGE) private readonly sideUsage: AiSideUsageTally,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.logger.info('Closing platform resources', { signal: signal ?? 'unknown' });
    await this.mailer.close().catch((error: unknown) => {
      this.logger.error('Failed to close the mail transport', error);
    });
    await this.queues.close().catch((error: unknown) => {
      this.logger.error('Failed to close queues', error);
    });
    // What was counted since the last write, while the database is still open.
    await this.sideUsage.stop();
    await this.prisma.$disconnect().catch((error: unknown) => {
      this.logger.error('Failed to disconnect Prisma', error);
    });
  }
}

@Global()
@Module({
  providers: [
    apiEnvProvider,
    loggerProvider,
    {
      provide: PRISMA,
      inject: [API_ENV],
      useFactory: (env: ApiEnv): PrismaClient =>
        createPrismaClient({ databaseUrl: env.DATABASE_URL }),
    },
    {
      provide: QUEUES,
      inject: [API_ENV, LOGGER],
      useFactory: (env: ApiEnv, logger: Logger): QueueRegistry =>
        new QueueRegistry({ redisUrl: env.REDIS_URL, logger }),
    },
    {
      provide: OBJECT_STORAGE,
      inject: [API_ENV, LOGGER],
      useFactory: (env: ApiEnv, logger: Logger): ObjectStorage =>
        new S3ObjectStorage({
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          bucket: env.S3_BUCKET,
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          forcePathStyle: env.S3_FORCE_PATH_STYLE,
          logger,
        }),
    },
    {
      provide: AI_SIDE_USAGE,
      inject: [PRISMA, LOGGER],
      useFactory: (prisma: PrismaClient, logger: Logger): AiSideUsageTally => {
        const tally = new AiSideUsageTally(prisma, {
          onError: (error, droppedCalls) => {
            logger.warn('Model calls beside the runs could not be counted', {
              droppedCalls,
              reason: error instanceof Error ? error.message : String(error),
            });
          },
        });
        tally.start();
        return tally;
      },
    },
    {
      provide: AI_PROVIDER,
      inject: [API_ENV, LOGGER, PRISMA, SettingsService, AI_SIDE_USAGE],
      useFactory: (
        env: ApiEnv,
        logger: Logger,
        prisma: PrismaClient,
        settings: SettingsService,
        sideUsage: AiSideUsageTally,
      ): AiProvider => {
        // The same observer the worker hands its providers (issue #385): a
        // checkpoint summary refused or rerouted counts like any other turn.
        const ops = createOpsRecorder(prisma, (what, error) => {
          logger.warn('Could not record an operational event', {
            what,
            reason: error instanceof Error ? error.message : String(error),
          });
        });
        // The same preferences the worker sends (ADR-063): a checkpoint
        // summary is an OpenRouter request like any other.
        const providerRoutingFor = createProviderRoutingResolver({
          readGlobal: async () => (await settings.get())['ai.providerRouting'],
          readOverride: async (slug) =>
            (
              await prisma.aiModel.findUnique({
                where: { slug },
                select: { providerRouting: true },
              })
            )?.providerRouting ?? null,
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
        // The only model call the API makes is the checkpoint summary, work
        // nobody asks for in person: the deployment's connection pays,
        // chosen by the resolver as `system` on every call (issue #406,
        // stage 3). The registry row decides who serves its model (#187);
        // Synthetic has no deployment connection, so it is refused.
        const environment = {
          OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
          CLINE_API_KEY: env.CLINE_API_KEY,
        };
        const routed = routeByModelWithKeys({
          base: openRouterFor(env.OPENROUTER_API_KEY ?? ''),
          providerOf: async (slug) =>
            (await prisma.aiModel.findUnique({ where: { slug }, select: { provider: true } }))
              ?.provider ?? null,
          keyFor: async (provider) => ({
            apiKey: await resolveDeploymentSecret(prisma, {
              purpose: 'checkpoint',
              provider,
              environment,
            }),
            personal: false,
          }),
          openRouterFor,
          fallbackEnabled: async () => (await settings.get())['ai.subscriptionFallback'],
          logger,
          appUrl: env.APP_URL,
          ops,
        });
        return chargedProvider(routed, chargeTo(sideUsage)('checkpoint', false));
      },
    },
    {
      provide: MAILER,
      inject: [API_ENV, LOGGER],
      // One transport per process, closed by `PlatformLifecycle` above: a
      // second one would mean a second connection pool and a second place the
      // relay is configured (issue #102).
      useFactory: (env: ApiEnv, logger: Logger): Mailer =>
        createMailerFromEnv({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          from: env.SMTP_FROM,
          user: env.SMTP_USER,
          password: env.SMTP_PASSWORD,
          logger,
        }),
    },
    {
      provide: AI_DEFAULT_MODEL,
      inject: [API_ENV],
      // Bootstrap value only: this is what a fresh process falls back to before
      // it ever reads the database. Runtime resolution goes through
      // `SettingsService.getKey('ai.defaultModelSlug')` (D4) -- callers that
      // need the effective model must ask the settings service, not this token.
      useFactory: (env: ApiEnv): string =>
        env.OPENROUTER_DEFAULT_MODEL ?? 'anthropic/claude-sonnet-4.5',
    },
    {
      provide: WorkspaceAccessService,
      inject: [PRISMA],
      useFactory: (prisma: PrismaClient): WorkspaceAccessService =>
        // The confinement of the current credential is read out of the request
        // context (issue #83, ADR-044), so a page-scoped token narrows every
        // access decision in the process without a single service learning
        // that page scopes exist.
        // The same goes for the workspace a run's agent profile holds it to
        // (issue #143).
        new WorkspaceAccessService(prisma, {
          current: currentPageScopeRestriction,
          workspace: currentConfinedWorkspace,
        }),
    },
    OutboxService,
    SettingsService,
    PlatformLifecycle,
  ],
  exports: [
    API_ENV,
    LOGGER,
    PRISMA,
    QUEUES,
    OBJECT_STORAGE,
    AI_PROVIDER,
    AI_SIDE_USAGE,
    AI_DEFAULT_MODEL,
    MAILER,
    WorkspaceAccessService,
    SettingsService,
  ],
})
export class PlatformModule {}
