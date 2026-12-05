import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  QUEUE_NAMES,
  SEARCH_ANSWER_MAX_CHARS,
  SEARCH_ANSWER_MAX_SOURCES,
  type SearchAnswer,
  type SearchAnswerResponse,
  searchAnswerSchema,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { ContextService } from '../context/context.service';
import { QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { AiModelResolverService } from './ai-model-resolver.service';

/**
 * How long an answer may take before the request answers `timed_out`. The
 * worker gives the model twenty-five seconds.
 */
export const SEARCH_ANSWER_TIMEOUT_MS = 35_000;

/**
 * The short AI answer beside a search (issue #298).
 *
 * The passages are compiled here, as the person, by the context compiler
 * (ADR-061): only pages they can read, only a page's own text, never the
 * attachment text in the search projection, so no file's words reach the
 * model this way (ADR-030, ADR-107). When nothing bears on the words no model
 * is asked and nothing is paid. The workspace searched pays, through the
 * worker, because only the worker reads a workspace's own key (ADR-090,
 * ADR-091); nothing is stored but the `ai_run` row it writes.
 */
@Injectable()
export class SearchAnswerService {
  constructor(
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
    private readonly modelResolver: AiModelResolverService,
    private readonly context: ContextService,
  ) {}

  async answer(input: {
    workspaceId: string;
    userId: string;
    q: string;
    correlationId: string;
  }): Promise<SearchAnswerResponse> {
    const respond = (answer: SearchAnswer): SearchAnswerResponse => ({
      workspaceId: input.workspaceId,
      query: input.q,
      answer,
    });

    await this.access.requireRole(input.workspaceId, input.userId);
    const settings = await this.settings.getForWorkspace(input.workspaceId);
    if (!settings['ai.enabled']) return respond({ outcome: 'failed', reason: 'ai_unavailable' });

    let model: Awaited<ReturnType<AiModelResolverService['resolveDefault']>>;
    try {
      model = await this.modelResolver.resolveDefault(input.workspaceId);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return respond({ outcome: 'failed', reason: 'ai_unavailable' });
    }

    const compiled = await this.context.compile(input.userId, {
      q: input.q,
      workspaceIds: [input.workspaceId],
      maxChars: SEARCH_ANSWER_MAX_CHARS,
      maxSources: SEARCH_ANSWER_MAX_SOURCES,
    });
    const sources = compiled.sources
      .slice(0, SEARCH_ANSWER_MAX_SOURCES)
      .map((source) => ({
        documentId: source.documentId,
        title: source.title.slice(0, 400),
        text: source.passages
          .map((passage) => passage.text)
          .join('\n…\n')
          .slice(0, SEARCH_ANSWER_MAX_CHARS),
      }))
      .filter((source) => source.text.trim().length > 0);
    if (sources.length === 0) return respond({ outcome: 'failed', reason: 'nothing_found' });

    try {
      const result = await this.queues.enqueueAndWait(
        QUEUE_NAMES.searchAnswer,
        {
          correlationId: input.correlationId,
          workspaceId: input.workspaceId,
          userId: input.userId,
          model: model.slug,
          provider: model.provider,
          question: input.q,
          // Numbered after the empty ones are gone, so `[n]` has no gaps.
          sources: sources.map((source, index) => ({ ...source, number: index + 1 })),
        },
        { timeoutMs: SEARCH_ANSWER_TIMEOUT_MS },
      );
      return respond(searchAnswerSchema.parse(result));
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) throw error;
      this.logger.warn('Search answer timed out', {
        workspaceId: input.workspaceId,
        correlationId: input.correlationId,
      });
      return respond({ outcome: 'failed', reason: 'timed_out' });
    }
  }
}
