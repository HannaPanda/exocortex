import { Controller, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type PageIconSuggestionResponse,
  pageIconSuggestionResponseSchema,
} from '@exocortex/contracts';

import { CountsAsWrite } from '../auth/request-class.decorator';
import { CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema } from '../common/zod';

import { PageIconSuggestionService } from './page-icon-suggestion.service';

/**
 * Page symbols suggested from the page's content (issue #351), the button in
 * the symbol picker. In the AI module because it is a model call that needs
 * the model resolver, which the documents module cannot import.
 */
@ApiTags('documents')
@Controller('api/documents')
export class PageIconSuggestionController {
  constructor(private readonly suggestions: PageIconSuggestionService) {}

  /** Waits for the model's answer and stores nothing on the page. */
  @Post(':documentId/icon/suggestions')
  @CountsAsWrite('A paid model call on the workspace key, recorded as an AI run.')
  @ApiCreatedResponse({ schema: openApiResponseSchema(pageIconSuggestionResponseSchema) })
  async suggest(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
  ): Promise<PageIconSuggestionResponse> {
    return this.suggestions.suggest({
      documentId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }
}
