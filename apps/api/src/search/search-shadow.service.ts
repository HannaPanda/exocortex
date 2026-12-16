import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { hitMatchesLiterally } from '@exocortex/ai';
import {
  type DecisionShadowJob,
  QUEUE_NAMES,
  SEARCH_SHADOW_EXCERPT_CHARS,
  SEARCH_SHADOW_TOP_K,
  type SearchResult,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { LOGGER } from '../common/logger.provider';
import { QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

/**
 * How long a search waits before it is judged, and how long a person typing
 * can push that out. A search box asks on every pause in typing; the shadow
 * judges the words somebody settled on, once.
 */
const SHADOW_DEBOUNCE_MS = 5_000;
const SHADOW_MAX_DELAY_MS = 30_000;

/**
 * Hands a search that has answered to the decision engine's shadow (issue
 * #108, ADR-127), and does nothing else.
 *
 * `observe` returns at once and never throws: the settings are read, the job
 * is enqueued and any failure is logged after the search has already
 * answered, so the search is neither slower nor less reliable for it
 * (ADR-020: a search never fails because of a model). The order and the hits
 * the caller got are not touched; the worker records a judgement beside them.
 */
@Injectable()
export class SearchShadowService {
  constructor(
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    private readonly settings: SettingsService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  observe(input: {
    workspaceId: string;
    userId: string;
    query: string;
    results: readonly Pick<SearchResult, 'documentId' | 'title' | 'snippet'>[];
  }): void {
    if (input.results.length === 0) return;
    void this.enqueue(input).catch((error: unknown) => {
      this.logger.warn('Search shadow could not be queued', {
        workspaceId: input.workspaceId,
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async enqueue(input: Parameters<SearchShadowService['observe']>[0]): Promise<void> {
    const settings = await this.settings.getForWorkspace(input.workspaceId);
    if (
      !settings['ai.enabled'] ||
      !settings['ai.decisionsEnabled'] ||
      !settings['search.rerankShadow']
    ) {
      return;
    }
    await this.queues.enqueueDebounced(QUEUE_NAMES.decisionShadow, shadowJob(input), {
      jobId: `search-shadow-${input.workspaceId}-${input.userId}`,
      delayMs: SHADOW_DEBOUNCE_MS,
      maxDelayMs: SHADOW_MAX_DELAY_MS,
    });
  }
}

/** The first page of hits as the caller saw them: title, plain excerpt, literal or not. */
export function shadowJob(input: {
  workspaceId: string;
  query: string;
  results: readonly Pick<SearchResult, 'documentId' | 'title' | 'snippet'>[];
}): DecisionShadowJob {
  return {
    correlationId: randomUUID(),
    kind: 'search_rerank',
    workspaceId: input.workspaceId,
    query: input.query,
    candidates: input.results.slice(0, SEARCH_SHADOW_TOP_K).map((hit, index) => ({
      documentId: hit.documentId,
      rank: index + 1,
      title: hit.title.slice(0, 400),
      excerpt: hit.snippet
        .replace(/<\/?mark>/gu, '')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, SEARCH_SHADOW_EXCERPT_CHARS),
      keywordMatch: hitMatchesLiterally(input.query, hit.title, hit.snippet),
    })),
  };
}
