import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type FavoriteListResponse,
  favoriteListResponseSchema,
  type FavoriteResponse,
  favoriteResponseSchema,
  type RemoveFavoriteResponse,
  removeFavoriteResponseSchema,
  type ReorderFavoriteRequest,
  reorderFavoriteRequestSchema,
} from '@exocortex/contracts';

import { CurrentSession } from '../auth/session.guard';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { FavoritesService } from './favorites.service';

/**
 * The person's favourite pages (issue #309). Under `/api/me` because the list
 * belongs to the person and crosses every workspace, like the shares they were
 * given. A favourite is addressed by its page, and adding one twice changes
 * nothing.
 */
@ApiTags('me')
@Controller('api/me/favorites')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(favoriteListResponseSchema) })
  async list(@CurrentSession() session: VerifiedSession): Promise<FavoriteListResponse> {
    return this.favorites.list(session.userId);
  }

  @Post(':documentId')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiResponseSchema(favoriteResponseSchema) })
  async add(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
  ): Promise<FavoriteResponse> {
    return this.favorites.add(documentId, session.userId);
  }

  @Delete(':documentId')
  @ApiOkResponse({ schema: openApiResponseSchema(removeFavoriteResponseSchema) })
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
  ): Promise<RemoveFavoriteResponse> {
    return this.favorites.remove(documentId, session.userId);
  }

  @Post(':documentId/reorder')
  @ApiBody({ schema: openApiSchema(reorderFavoriteRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(favoriteResponseSchema) })
  async reorder(
    @CurrentSession() session: VerifiedSession,
    @Param('documentId') documentId: string,
    @Body(zodPipe(reorderFavoriteRequestSchema)) body: ReorderFavoriteRequest,
  ): Promise<FavoriteResponse> {
    return this.favorites.reorder(documentId, session.userId, body);
  }
}
