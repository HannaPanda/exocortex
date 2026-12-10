import { z } from 'zod';

import { opsNoticeListResponseSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * The operational notices the deployment's admins were sent (issue #385,
 * ADR-111), so an agent asked "what went wrong in the background" reads what
 * the push and the Telegram line said. Needs deployment administrator rights,
 * which the API checks.
 */
const opsNoticesTool = defineTool({
  name: 'exo_ops_notices',
  description:
    'Listet die letzten Betriebsmeldungen an die Admins, neueste zuerst: Störung der ' +
    'Texterkennung für PDFs, Antworten, die statt über das Abo über OpenRouter liefen ' +
    '(Tageszusammenfassung mit geschätzten Kosten), ein Modell, das das Abo nicht abdeckt, ein ' +
    'Modell ohne erreichbaren Anbieter und gescheiterte Gedächtnis-Jobs. Nur Art, Anzahl, Betrag ' +
    'und Modellname, nie Inhalte. Braucht globale Administratorrechte.',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(200).optional().describe('höchstens so viele, Standard 50'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/admin/ops-notices',
      query: { limit: input.limit },
      responseSchema: opsNoticeListResponseSchema,
    });
    if (result.notices.length === 0) {
      return { text: 'Noch keine Betriebsmeldungen.', data: result };
    }
    const lines = result.notices.map(
      (notice) => `- ${notice.sentAt} [${notice.kind}] ${notice.title}: ${notice.body}`,
    );
    return { text: lines.join('\n'), data: result };
  },
});

export const OPS_NOTICE_TOOLS: readonly AnyToolDefinition[] = [opsNoticesTool];
