import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import {
  type ReportToolUsageRequest,
  reportToolUsageRequestSchema,
  type ReportToolUsageResponse,
  reportToolUsageResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { ToolUsageService } from './tool-usage.service';

/**
 * Where the stdio MCP bin reports the tools it ran (issue #402, ADR-125).
 *
 * The bin calls the REST API directly, one or more requests per tool, and
 * none of them names the tool; so it says afterwards, on a request of its
 * own, which tool ran and how it ended. Only an API token may report, which
 * is the credential the bin runs with: a browser session or the worker has
 * no stdio calls to report, and a counter anyone could post to from a page
 * would count nothing worth reading. The request class is `read` for every
 * scope (`requestClassFor`), because a read-only token's calls are calls too.
 */
@ApiTags('tool-usage')
@Controller('api/tool-usage')
export class ToolUsageController {
  constructor(private readonly usage: ToolUsageService) {}

  @Post()
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(reportToolUsageRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(reportToolUsageResponseSchema) })
  report(
    @Req() request: AuthenticatedRequest,
    @Body(zodPipe(reportToolUsageRequestSchema)) body: ReportToolUsageRequest,
  ): ReportToolUsageResponse {
    if (request.exocortexCredential !== 'api_token') {
      throw AppError.forbidden('Only the stdio MCP server reports tool calls, with its API token');
    }
    return this.usage.report(body.calls);
  }
}
