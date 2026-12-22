import { z } from 'zod';

import {
  DOCUMENT_DESCRIPTION_MAX,
  documentDetailSchema,
  documentSummarySchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

const pageDescriptionSetInputSchema = z
  .object({
    documentId: idSchema,
    description: z
      .string()
      .trim()
      .max(DOCUMENT_DESCRIPTION_MAX)
      .nullable()
      .optional()
      .describe('Wofür die Seite oder Datenbank da ist; leer oder null entfernt die Beschreibung.'),
    hidden: z
      .boolean()
      .optional()
      .describe('true klappt eine geschriebene Beschreibung weg, false zeigt sie wieder.'),
  })
  .refine((value) => value.description !== undefined || value.hidden !== undefined, {
    message: 'At least one of "description" or "hidden" must be provided',
  });

/** One field for pages, databases and projects (issue #451). */
export const pageDescriptionSetTool: AnyToolDefinition = defineTool({
  name: 'exo_page_description_set',
  description:
    'Setzt die Beschreibung einer Seite, einer Datenbank oder eines Projekts: ein kurzer Text ' +
    'unter dem Titel, der sagt, wofür sie da ist und was dorthin gehört ("Hier sammle ich ' +
    'Kochrezepte"). Oder blendet sie aus und wieder ein (hidden). Die Suche und ' +
    'exo_page_suggest_parent lesen sie mit. Lesen: exo_page_read, exo_page_tree, bei einer ' +
    'Datenbank exo_database_schema.',
  inputSchema: pageDescriptionSetInputSchema,
  surfaces: ['mcp', 'ai'],
  // Beside layout and cover rather than among the tools every run carries (issue #429).
  domain: 'appearance',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    await client.request({
      method: 'PATCH',
      path: `/api/documents/${input.documentId}`,
      body: {
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.hidden === undefined ? {} : { descriptionHidden: input.hidden }),
      },
      responseSchema: documentSummarySchema,
    });
    const detail = await client.request({
      method: 'GET',
      path: `/api/documents/${input.documentId}`,
      responseSchema: documentDetailSchema,
    });
    const description = detail.description ?? null;
    const hidden = detail.descriptionHidden === true;
    return {
      text:
        description === null
          ? `„${detail.title}“ hat jetzt keine Beschreibung.`
          : `Beschreibung von „${detail.title}“${hidden ? ' (ausgeblendet)' : ''}: ${description}`,
      data: { documentId: input.documentId, description, hidden },
    };
  },
});
