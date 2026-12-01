import { z } from 'zod';

import {
  type Favorite,
  favoriteListResponseSchema,
  favoriteResponseSchema,
  idSchema,
  removeFavoriteResponseSchema,
  reorderFavoriteRequestSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Favourite pages (issue #309).
 *
 * The list belongs to the account, not to a workspace, so none of these tools
 * takes a workspaceId. A favourite grants nothing: a page the account can no
 * longer read is left out of the list without a word, and a page in the trash
 * too.
 */

function line(favorite: Favorite, index: number): string {
  const shared = favorite.access === 'share' ? ', geteilt' : '';
  return `${index + 1}. ${favorite.document.title} (id: ${favorite.document.id}) aus „${favorite.workspaceName}" (workspaceId: ${favorite.document.workspaceId}${shared})`;
}

export const favoritesTool: AnyToolDefinition = defineTool({
  name: 'exo_favorites',
  description:
    'Listet die Favoriten dieses Kontos in ihrer Reihenfolge, über alle Arbeitsbereiche hinweg ' +
    '(auch mit dem Konto geteilte Seiten). Es sind die Seiten, die die Person oben in der ' +
    'linken Leiste griffbereit hält. Seiten ohne Leserecht oder im Papierkorb fehlen still.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/favorites',
      responseSchema: favoriteListResponseSchema,
    });
    if (result.favorites.length === 0) {
      return { text: 'Dieses Konto hat keine Favoriten.', data: result };
    }
    return { text: result.favorites.map(line).join('\n'), data: result };
  },
});

export const favoriteAddTool: AnyToolDefinition = defineTool({
  name: 'exo_favorite_add',
  description:
    'Macht eine Seite zum Favoriten dieses Kontos; sie erscheint dann oben in der linken Leiste, ' +
    'am Ende der Favoriten. Schon ein Favorit: bleibt an seinem Platz. Geht für jede Seite, die ' +
    'das Konto lesen kann, auch geteilte.',
  inputSchema: z.object({ documentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'Favoriten',
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/me/favorites/${encodeURIComponent(input.documentId)}`,
      responseSchema: favoriteResponseSchema,
    });
    return {
      text: `„${result.favorite.document.title}" ist ein Favorit.`,
      data: result,
    };
  },
});

export const favoriteRemoveTool: AnyToolDefinition = defineTool({
  name: 'exo_favorite_remove',
  description:
    'Nimmt eine Seite aus den Favoriten dieses Kontos. Die Seite selbst bleibt unberührt. ' +
    'Geht auch, wenn das Konto die Seite nicht mehr lesen kann.',
  inputSchema: z.object({ documentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'Favoriten',
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/me/favorites/${encodeURIComponent(input.documentId)}`,
      responseSchema: removeFavoriteResponseSchema,
    });
    return {
      text: result.removed
        ? 'Die Seite ist kein Favorit mehr.'
        : 'Die Seite war kein Favorit; nichts geändert.',
      data: result,
    };
  },
});

export const favoriteReorderTool: AnyToolDefinition = defineTool({
  name: 'exo_favorite_reorder',
  description:
    'Verschiebt einen Favoriten (documentId) direkt hinter afterDocumentId oder direkt vor ' +
    'beforeDocumentId, beides Seiten, die schon Favoriten sind. Genau eins der beiden angeben. ' +
    'Die Reihenfolge liest exo_favorites.',
  inputSchema: z
    .object({
      documentId: idSchema,
      afterDocumentId: idSchema.optional(),
      beforeDocumentId: idSchema.optional(),
    })
    .refine(
      (value) => (value.afterDocumentId === undefined) !== (value.beforeDocumentId === undefined),
      { message: 'Genau eins von afterDocumentId und beforeDocumentId angeben' },
    ),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'Favoriten',
  async execute(client, input) {
    const body = reorderFavoriteRequestSchema.parse({
      afterDocumentId: input.afterDocumentId,
      beforeDocumentId: input.beforeDocumentId,
    });
    const result = await client.request({
      method: 'POST',
      path: `/api/me/favorites/${encodeURIComponent(input.documentId)}/reorder`,
      body,
      responseSchema: favoriteResponseSchema,
    });
    return {
      text: `„${result.favorite.document.title}" steht jetzt an der neuen Stelle.`,
      data: result,
    };
  },
});

export const FAVORITE_TOOLS: readonly AnyToolDefinition[] = [
  favoritesTool,
  favoriteAddTool,
  favoriteRemoveTool,
  favoriteReorderTool,
];
