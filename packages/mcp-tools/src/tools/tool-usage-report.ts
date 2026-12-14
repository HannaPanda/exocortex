import { z } from 'zod';

import {
  MAX_TOOL_USAGE_DAYS,
  type ToolUsageResponse,
  toolUsageResponseSchema,
  toolUsageSurfaceSchema,
  type ToolUsageTool,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * How often each tool is called, over all three surfaces (issue #402,
 * ADR-125), so an agent asked "which tools does nobody use" reads what the
 * admin page shows. Reading only, and only for deployment admins, which the
 * API checks. On both agent surfaces: the answer is about the deployment,
 * not about the run asking, and it holds names and numbers, never a person.
 */

const SURFACE_LABEL = { ai: 'KI', 'mcp-http': 'MCP über HTTP', 'mcp-stdio': 'MCP über stdio' };

/** Rows the text names; `data.tools` carries all of them. */
const TEXT_ROWS = 60;

function describeTool(tool: ToolUsageTool): string {
  const { calls, outcomes } = tool;
  const parts = [
    `${tool.tool}: ${calls.total} (KI ${calls.ai}, HTTP ${calls['mcp-http']}, stdio ${calls['mcp-stdio']})`,
  ];
  if (outcomes.error + outcomes.refused > 0) {
    parts.push(`Fehler ${outcomes.error}, abgelehnt ${outcomes.refused}`);
  }
  if (tool.viaDispatcher > 0) parts.push(`über Dispatcher ${tool.viaDispatcher}`);
  parts.push(
    tool.lastCalledAt === null ? 'nie gezählt' : `zuletzt ${tool.lastCalledAt.slice(0, 10)}`,
  );
  if (tool.offeredOn.length === 0) parts.push('nicht mehr im Katalog');
  return `- ${parts.join(', ')}`;
}

export function describeToolUsage(usage: ToolUsageResponse): string {
  const scope = usage.surface === null ? 'alle Oberflächen' : `nur ${SURFACE_LABEL[usage.surface]}`;
  const { calls, outcomes } = usage.totals;
  const head = [
    `Werkzeugaufrufe der letzten ${usage.days} Tage ab ${usage.from} (${scope}), ` +
      `gezählt seit ${usage.countedSince ?? 'noch nie'}.`,
    `${calls.total} Aufrufe: KI ${calls.ai}, MCP über HTTP ${calls['mcp-http']}, ` +
      `MCP über stdio ${calls['mcp-stdio']}; ok ${outcomes.ok}, Fehler ${outcomes.error}, ` +
      `abgelehnt ${outcomes.refused}.`,
    `${usage.unusedCount} von ${usage.catalogueCount} Werkzeugen im Katalog ohne Aufruf in diesem Zeitraum.`,
  ];
  if (usage.tools.length === 0) return head.join('\n');
  const shown = usage.tools.slice(0, TEXT_ROWS).map(describeTool);
  const rest = usage.tools.length - shown.length;
  return [
    ...head,
    '',
    usage.unused ? 'Ohne Aufruf (zuletzt = letzter bekannter Aufruf):' : 'Nach Aufrufen:',
    ...shown,
    ...(rest > 0 ? [`… und ${rest} weitere (alle in data.tools).`] : []),
  ].join('\n');
}

const toolUsageTool = defineTool({
  name: 'exo_tool_usage',
  description:
    'Wie oft jedes Werkzeug aufgerufen wurde, je Oberfläche (eingebaute KI, MCP über HTTP, MCP ' +
    'über stdio) und Ausgang (ok, Fehler, abgelehnt), mit dem letzten Aufruf. Bei Werkzeugen, die ' +
    'ein Dispatcher wie exo_tool_read ausgeführt hat, steht die Zahl beim eigentlichen Werkzeug. ' +
    'Mit unused: true stattdessen die Werkzeuge im Katalog, die im Zeitraum niemand aufgerufen ' +
    'hat. Nur Namen und Zahlen, keine Personen und keine Inhalte. Braucht globale ' +
    'Administratorrechte.',
  inputSchema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(MAX_TOOL_USAGE_DAYS)
      .optional()
      .describe('die letzten so vielen Tage, heute eingeschlossen; Standard 30'),
    surface: toolUsageSurfaceSchema.optional().describe('nur diese Oberfläche'),
    unused: z.boolean().optional().describe('nur die Werkzeuge ohne Aufruf im Zeitraum'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client, input) {
    const usage = await client.request({
      method: 'GET',
      path: '/api/admin/tool-usage',
      query: {
        days: input.days,
        surface: input.surface,
        unused: input.unused === undefined ? undefined : String(input.unused),
      },
      responseSchema: toolUsageResponseSchema,
    });
    return { text: describeToolUsage(usage), data: usage };
  },
});

export const TOOL_USAGE_REPORT_TOOLS: readonly AnyToolDefinition[] = [toolUsageTool];
