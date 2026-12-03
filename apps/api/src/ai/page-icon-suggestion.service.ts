import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canEditDocument, WorkspaceAccessService } from '@exocortex/auth';
import {
  type PageIconSuggestion,
  type PageIconSuggestionResponse,
  pageIconSuggestionSchema,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { AppError } from '../common/app-error';
import { currentAiRunId } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { isProseMirrorNode, readPageAbout } from '../documents/cover-context';
import { coverPayerLookups, resolveCoverPayer } from '../documents/cover-payer';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { AiModelResolverService } from './ai-model-resolver.service';

/**
 * How long a suggestion may take before the request answers `timed_out`. The
 * worker gives the model twenty seconds, as for a title (issue #233).
 */
export const PAGE_ICON_SUGGESTION_TIMEOUT_MS = 30_000;

/**
 * Page symbols suggested from the page's content (issue #351).
 *
 * The person must be able to change the page's symbol, because a suggestion
 * is only worth its price when it can be set. What the model may know is read
 * here, where the page was just authorized, by the same rule a cover's page
 * context follows (`readPageAbout`): title, headings as topics, summary or
 * opening, never code, formulas or attachment text. Who pays is the cover's
 * rule as well (issue #264). The worker answers, because only it reads a
 * workspace's own key (ADR-090, ADR-091); nothing is stored but the `ai_run`
 * row the worker writes.
 */
@Injectable()
export class PageIconSuggestionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
    private readonly modelResolver: AiModelResolverService,
  ) {}

  async suggest(input: {
    documentId: string;
    userId: string;
    correlationId: string;
  }): Promise<PageIconSuggestionResponse> {
    const answer = (suggestion: PageIconSuggestion): PageIconSuggestionResponse => ({
      documentId: input.documentId,
      suggestion,
    });

    const context = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(context.role, context.document));

    const page = await this.prisma.document.findUnique({
      where: { id: input.documentId },
      select: {
        title: true,
        content: { select: { proseMirrorJson: true } },
        digest: { select: { summary: true } },
      },
    });
    if (page === null) throw AppError.notFound('Document');
    const json = page.content?.proseMirrorJson;
    const about = readPageAbout({
      title: page.title,
      summary: page.digest?.summary ?? null,
      document: isProseMirrorNode(json) ? json : null,
    });
    if (about.title.length === 0 && about.topics.length === 0 && about.passage.length === 0) {
      return answer({ outcome: 'failed', reason: 'nothing_to_suggest' });
    }

    const payer = await resolveCoverPayer(
      { context, userId: input.userId, runId: currentAiRunId() },
      coverPayerLookups(this.prisma),
    );
    const settings = await this.settings.getForWorkspace(payer.workspaceId);
    if (!settings['ai.enabled']) return answer({ outcome: 'failed', reason: 'ai_unavailable' });

    let model: Awaited<ReturnType<AiModelResolverService['resolveDefault']>>;
    try {
      model = await this.modelResolver.resolveDefault(payer.workspaceId);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return answer({ outcome: 'failed', reason: 'ai_unavailable' });
    }

    try {
      const result = await this.queues.enqueueAndWait(
        QUEUE_NAMES.pageIconSuggestion,
        {
          correlationId: input.correlationId,
          documentId: input.documentId,
          workspaceId: payer.workspaceId,
          userId: input.userId,
          model: model.slug,
          provider: model.provider,
          title: about.title,
          topics: about.topics,
          passage: about.passage,
        },
        { timeoutMs: PAGE_ICON_SUGGESTION_TIMEOUT_MS },
      );
      return answer(pageIconSuggestionSchema.parse(result));
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) throw error;
      this.logger.warn('Icon suggestion timed out', {
        documentId: input.documentId,
        correlationId: input.correlationId,
      });
      return answer({ outcome: 'failed', reason: 'timed_out' });
    }
  }
}
