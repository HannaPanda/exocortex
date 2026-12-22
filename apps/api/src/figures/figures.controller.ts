import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import {
  checkFigure,
  type CheckFigureRequest,
  checkFigureRequestSchema,
  type CheckFigureResponse,
  checkFigureResponseSchema,
} from '@exocortex/contracts';

import { ReadsOnly } from '../auth/request-class.decorator';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

/**
 * Whether a figure's definition can be drawn (issue #424, ADR-149).
 *
 * For an agent, before it puts the block into an answer or a page. Nothing is
 * stored: the figure lives in the text it is written into, and the browser
 * asks the same function again before it draws.
 */
@ApiTags('figures')
@Controller('api/figures')
export class FiguresController {
  @Post('check')
  @HttpCode(200)
  @ReadsOnly()
  @ApiBody({ schema: openApiSchema(checkFigureRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(checkFigureResponseSchema) })
  check(@Body(zodPipe(checkFigureRequestSchema)) body: CheckFigureRequest): CheckFigureResponse {
    const checked = checkFigure(body.definition);
    return checked.ok ? { ok: true, problem: null } : { ok: false, problem: checked.problem };
  }
}
