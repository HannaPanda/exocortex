import { Body, Controller, Post } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type GenerateImageRequest,
  generateImageRequestSchema,
  type GenerateImageResponse,
  generateImageResponseSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { currentCorrelationId } from '../common/correlation';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { ImageGenerationService } from './image-generation.service';

/**
 * A picture drawn on request (issue #350, ADR-106). The route behind
 * `exo_image_generate`: the chat's assistant draws into its own chat, an
 * agent names the page. Waits for the picture and answers with it.
 */
@ApiTags('ai')
@Controller('api/ai/images')
export class ImageGenerationController {
  constructor(private readonly images: ImageGenerationService) {}

  @Post()
  @ApiBody({ schema: openApiSchema(generateImageRequestSchema) })
  @ApiCreatedResponse({ schema: openApiResponseSchema(generateImageResponseSchema) })
  async generate(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(generateImageRequestSchema)) body: GenerateImageRequest,
  ): Promise<GenerateImageResponse> {
    return this.images.generate({
      request: body,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }
}
