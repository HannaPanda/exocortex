import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type SearchAnswerRequest,
  searchAnswerRequestSchema,
  type SearchAnswerResponse,
  searchAnswerResponseSchema,
} from '@exocortex/contracts';

import { CountsAsWrite } from '../auth/request-class.decorator';
import { CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, zodPipe } from '../common/zod';

import { SearchAnswerService } from './search-answer.service';

/**
 * The short AI answer beside a search (issue #298), asked for by the search
 * area when its switch is on. A POST although it changes no page: every call
 * is paid, and a token that may only read should not spend the workspace's
 * key. In the AI module because it needs the model resolver.
 */
@ApiTags('search')
@Controller('api/workspaces/:workspaceId/search')
export class SearchAnswerController {
  constructor(private readonly answers: SearchAnswerService) {}

  /** Waits for the model's answer and stores nothing but the run row. */
  @Post('answer')
  @CountsAsWrite('A paid model call on the workspace key, recorded as an AI run.')
  @ApiCreatedResponse({ schema: openApiResponseSchema(searchAnswerResponseSchema) })
  async answer(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(searchAnswerRequestSchema)) body: SearchAnswerRequest,
  ): Promise<SearchAnswerResponse> {
    return this.answers.answer({
      workspaceId,
      userId: session.userId,
      q: body.q,
      correlationId: currentCorrelationId(),
    });
  }
}
