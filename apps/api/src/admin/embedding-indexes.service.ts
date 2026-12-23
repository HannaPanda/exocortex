import { Inject, Injectable } from '@nestjs/common';

import { workspacesWithoutEmbedding } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type EmbeddingIndex,
  type EmbeddingIndexDeleteResponse,
  type EmbeddingIndexListResponse,
  type EmbeddingIndexRole,
  isLocalEmbeddingModel,
  parseEmbeddingModel,
} from '@exocortex/contracts';
import {
  countEmbeddingIndexes,
  countPagesWithoutEmbedding,
  deleteEmbeddingIndex,
  type PrismaClient,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

/**
 * The semantic indexes side by side (ADR-146): how complete each is, and the
 * deletion of one nothing writes any more. Changing over is an ordinary
 * settings change, so there is no route for it here.
 */
@Injectable()
export class EmbeddingIndexesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly settings: SettingsService,
  ) {}

  async list(): Promise<EmbeddingIndexListResponse> {
    const [settings, named, counts, refusing] = await Promise.all([
      this.settings.get(),
      this.named(),
      countEmbeddingIndexes(this.prisma),
      workspacesWithoutEmbedding(this.prisma, (this.env.OPENROUTER_API_KEY ?? '').length > 0),
    ]);
    const byKey = new Map(counts.map((entry) => [entry.key, entry]));
    const indexes: EmbeddingIndex[] = [];
    for (const [key, { role, model, dimensions }] of named) {
      const stored = byKey.get(key);
      indexes.push({
        key,
        role,
        model,
        dimensions,
        pages: stored?.pages ?? 0,
        passages: stored?.passages ?? 0,
        missingPages: await countPagesWithoutEmbedding(
          this.prisma,
          key,
          isLocalEmbeddingModel(model) ? [] : refusing,
        ),
        lastWrittenAt: stored?.lastWrittenAt?.toISOString() ?? null,
      });
    }
    for (const stored of counts) {
      if (named.has(stored.key)) continue;
      indexes.push({
        ...stored,
        role: 'retired',
        model: null,
        missingPages: null,
        lastWrittenAt: stored.lastWrittenAt?.toISOString() ?? null,
      });
    }
    return {
      semanticEnabled: settings['search.semanticEnabled'],
      localServer: this.env.EMBEDDING_LOCAL_BASE_URL !== undefined,
      indexes,
    };
  }

  async delete(key: string, userId: string): Promise<EmbeddingIndexDeleteResponse> {
    // Asked of the settings, whether or not semantic search is on: an index
    // that is only paused is not one nobody wants.
    if ((await this.named()).has(key)) {
      throw AppError.conflict('This index is the one search uses or the one being built beside it');
    }
    const known = await countEmbeddingIndexes(this.prisma);
    if (!known.some((entry) => entry.key === key)) {
      throw AppError.notFound('Embedding index');
    }
    const deletedVectors = await deleteEmbeddingIndex(this.prisma, key);
    // Logged rather than audited: an audit row belongs to a workspace, and
    // this is the whole deployment's.
    this.logger.info('An embedding index was deleted', { key, deletedVectors, userId });
    return { key, deletedVectors };
  }

  /** The indexes the settings name, by the key they are stored under. */
  private async named(): Promise<
    Map<string, { role: EmbeddingIndexRole; model: string; dimensions: number }>
  > {
    const settings = await this.settings.get();
    const named = new Map<
      string,
      { role: EmbeddingIndexRole; model: string; dimensions: number }
    >();
    const slugs = [
      ['active', settings['search.embeddingModelSlug']],
      ['shadow', settings['search.embeddingShadowModelSlug']],
    ] as const;
    for (const [role, slug] of slugs) {
      const model = slug === null ? null : parseEmbeddingModel(slug);
      if (model === null || named.has(model.indexKey)) continue;
      named.set(model.indexKey, { role, model: model.slug, dimensions: model.dimensions });
    }
    return named;
  }
}
