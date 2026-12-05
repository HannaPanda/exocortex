import { NestFactory } from '@nestjs/core';
import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';

import { type ApiEnv } from '@exocortex/config';
import { type Logger, startTracing } from '@exocortex/logger';

import { AppModule } from './app.module';
import { API_ENV, LOGGER } from './common/logger.provider';
import { buildOpenApiDocument, configureApiHttp, createApiAdapter } from './http-app';

import 'reflect-metadata';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createApiAdapter(), {
    // Nest's own logger is replaced by the structured pino logger.
    logger: ['error', 'warn'],
    bufferLogs: true,
  });

  const env = app.get<ApiEnv>(API_ENV);
  const logger = app.get<Logger>(LOGGER);

  // Tracing comes up before the first request is served, and comes to nothing
  // when no collector is configured (issue #57).
  const tracing = await startTracing({
    serviceName: 'api',
    endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    headers: env.OTEL_EXPORTER_OTLP_HEADERS,
    sampleRatio: env.OTEL_TRACES_SAMPLER_RATIO,
    enabled: env.OTEL_TRACES_ENABLED,
    environment: env.NODE_ENV,
    logger,
  });

  await configureApiHttp(app);

  app.enableShutdownHooks();

  SwaggerModule.setup('docs', app, buildOpenApiDocument(app), {
    jsonDocumentUrl: 'docs/openapi.json',
  });

  await app.listen({ port: env.API_PORT, host: '127.0.0.1' });
  logger.info('API listening', {
    port: env.API_PORT,
    environment: env.NODE_ENV,
    appUrl: env.APP_URL,
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('Shutting down API', { signal });
    try {
      await app.close();
      await tracing?.shutdown();
      process.exit(0);
    } catch (error) {
      logger.fatal('Graceful shutdown failed', error);
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap().catch((error: unknown) => {
  console.error('Failed to start the API:', error);
  process.exit(1);
});
