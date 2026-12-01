import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  type Favorite,
  type FavoriteListResponse,
  type FavoriteResponse,
  type RemoveFavoriteResponse,
  type ReorderFavoriteRequest,
} from '@exocortex/contracts';
import { generateOrderKey, type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { DOCUMENT_SELECT, toSummary } from '../documents/document-shape';
import { PRISMA } from '../platform/platform.module';

/** A list a person scrolls through in the sidebar, not an archive. */
export const MAX_FAVORITES = 100;

const FAVORITE_SELECT = {
  id: true,
  documentId: true,
  orderKey: true,
  createdAt: true,
  document: { select: { ...DOCUMENT_SELECT, workspace: { select: { name: true } } } },
} as const;

/**
 * Favourite pages (issue #309).
 *
 * The rows belong to the person and cross every workspace. A row is never a
 * permission: every read asks `findDocumentContext` again for each page, so a
 * withdrawn share, a lost membership or a credential confined to another
 * branch hides the favourite silently, and the row comes back into view if
 * the access does. A page in the trash is left out the same way.
 */
@Injectable()
export class FavoritesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async list(userId: string): Promise<FavoriteListResponse> {
    const rows = await this.prisma.documentFavorite.findMany({
      where: { userId, document: { archivedAt: null } },
      orderBy: { orderKey: 'asc' },
      select: FAVORITE_SELECT,
      take: MAX_FAVORITES,
    });
    const favorites: Favorite[] = [];
    for (const row of rows) {
      const context = await this.access.findDocumentContext(row.documentId, userId);
      if (context === null) continue;
      favorites.push(this.toFavorite(row, context.grant.source));
    }
    return { favorites };
  }

  /** Idempotent: a page that already is a favourite keeps its place. */
  async add(documentId: string, userId: string): Promise<FavoriteResponse> {
    const context = await this.access.requireDocumentContext(documentId, userId);
    if (context.document.archivedAt !== null) {
      throw AppError.conflict('A page in the trash cannot become a favourite');
    }

    const existing = await this.prisma.documentFavorite.findUnique({
      where: { userId_documentId: { userId, documentId } },
      select: FAVORITE_SELECT,
    });
    if (existing !== null) return { favorite: this.toFavorite(existing, context.grant.source) };

    const count = await this.prisma.documentFavorite.count({ where: { userId } });
    if (count >= MAX_FAVORITES) {
      throw AppError.conflict(`At most ${MAX_FAVORITES} pages can be favourites`);
    }
    const last = await this.prisma.documentFavorite.findFirst({
      where: { userId },
      orderBy: { orderKey: 'desc' },
      select: { orderKey: true },
    });
    const created = await this.prisma.documentFavorite.upsert({
      where: { userId_documentId: { userId, documentId } },
      create: { userId, documentId, orderKey: generateOrderKey(last?.orderKey ?? null, null) },
      update: {},
      select: FAVORITE_SELECT,
    });
    return { favorite: this.toFavorite(created, context.grant.source) };
  }

  /**
   * Removing needs no access to the page: the row is the person's own, and a
   * favourite on a page they can no longer read must still be removable.
   */
  async remove(documentId: string, userId: string): Promise<RemoveFavoriteResponse> {
    const { count } = await this.prisma.documentFavorite.deleteMany({
      where: { userId, documentId },
    });
    return { removed: count > 0 };
  }

  async reorder(
    documentId: string,
    userId: string,
    request: ReorderFavoriteRequest,
  ): Promise<FavoriteResponse> {
    const context = await this.access.requireDocumentContext(documentId, userId);
    const existing = await this.prisma.documentFavorite.findUnique({
      where: { userId_documentId: { userId, documentId } },
      select: { id: true },
    });
    if (existing === null) throw AppError.notFound('Favourite');

    const neighbours = await this.prisma.documentFavorite.findMany({
      where: { userId, id: { not: existing.id } },
      orderBy: { orderKey: 'asc' },
      select: { documentId: true, orderKey: true },
    });
    const anchorId = request.afterDocumentId ?? request.beforeDocumentId;
    const index = neighbours.findIndex((entry) => entry.documentId === anchorId);
    if (index === -1) throw AppError.notFound('The favourite to move next to');

    const anchor = neighbours[index]?.orderKey ?? null;
    const before =
      request.afterDocumentId !== undefined ? anchor : (neighbours[index - 1]?.orderKey ?? null);
    const after =
      request.afterDocumentId !== undefined ? (neighbours[index + 1]?.orderKey ?? null) : anchor;

    const row = await this.prisma.documentFavorite.update({
      where: { id: existing.id },
      data: { orderKey: generateOrderKey(before, after) },
      select: FAVORITE_SELECT,
    });
    return { favorite: this.toFavorite(row, context.grant.source) };
  }

  private toFavorite(
    row: {
      id: string;
      orderKey: string;
      createdAt: Date;
      document: Parameters<typeof toSummary>[0] & { workspace: { name: string } };
    },
    access: 'membership' | 'share',
  ): Favorite {
    return {
      id: row.id,
      document: toSummary(row.document),
      workspaceName: row.document.workspace.name,
      access,
      orderKey: row.orderKey,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
