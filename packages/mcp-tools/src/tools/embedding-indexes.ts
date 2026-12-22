import { z } from 'zod';

import {
  type EmbeddingIndex,
  embeddingIndexDeleteResponseSchema,
  embeddingIndexListResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

const ROLE: Record<EmbeddingIndex['role'], string> = {
  active: 'die Suche nutzt ihn',
  shadow: 'wird daneben aufgebaut',
  retired: 'wird nicht mehr geführt',
};

/** The semantic indexes side by side (ADR-146). Deployment administrators only. */
const embeddingIndexesTool = defineTool({
  name: 'exo_embedding_indexes',
  description:
    'Zeigt die Indexe der semantischen Suche, einen je Vektor-Modell: welchen die Suche nutzt, ' +
    'welcher daneben aufgebaut wird und wie viele Seiten dort noch fehlen, und welche niemand ' +
    'mehr führt. So prüfst du vor einem Modellwechsel, ob der neue Index vollständig ist. Den ' +
    'Wechsel selbst macht ein Admin mit den Einstellungen search.embeddingModelSlug und ' +
    'search.embeddingShadowModelSlug. Braucht globale Administratorrechte.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/admin/embedding-indexes',
      responseSchema: embeddingIndexListResponseSchema,
    });
    const lines = result.indexes.map(
      (index) =>
        `- ${index.key} (${ROLE[index.role]}): ${index.pages} Seiten, ${index.passages} Abschnitte` +
        (index.missingPages === null ? '' : `, ${index.missingPages} Seiten fehlen noch`),
    );
    const head = [
      `Semantische Suche: ${result.semanticEnabled ? 'an' : 'aus'}.`,
      `Eigener Modell-Server: ${result.localServer ? 'eingerichtet' : 'nicht eingerichtet'}.`,
    ];
    return { text: [...head, ...lines].join('\n'), data: result };
  },
});

const embeddingIndexDeleteTool = defineTool({
  name: 'exo_embedding_index_delete',
  description:
    'Löscht einen Index der semantischen Suche, den niemand mehr führt (key aus ' +
    'exo_embedding_indexes). Der Index, den die Suche nutzt, und der, der gerade aufgebaut ' +
    'wird, werden abgelehnt. Danach gibt es für dieses Modell keinen schnellen Weg zurück: er ' +
    'müsste neu berechnet werden. Braucht globale Administratorrechte.',
  inputSchema: z.object({ key: z.string().min(1).max(200) }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: true,
  destructive: true,
  target: (input) => `embedding-index:${input.key}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: '/api/admin/embedding-indexes',
      query: { key: input.key },
      responseSchema: embeddingIndexDeleteResponseSchema,
    });
    return {
      text: `Index ${result.key} gelöscht (${result.deletedVectors} Vektoren).`,
      data: result,
    };
  },
});

export const EMBEDDING_INDEX_TOOLS: readonly AnyToolDefinition[] = [
  embeddingIndexesTool,
  embeddingIndexDeleteTool,
];
