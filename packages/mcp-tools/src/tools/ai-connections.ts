import { z } from 'zod';

import {
  type AiConnection,
  aiConnectionListResponseSchema,
  aiConnectionResponseSchema,
  aiConnectionRouteResponseSchema,
  type AiConnectionTestResponse,
  aiConnectionTestResponseSchema,
  aiConnectionUpdateIsEmpty,
  type AiPrivacyResponse,
  aiPrivacyResponseSchema,
  createAiConnectionRequestSchema,
  deleteAiConnectionResponseSchema,
  idSchema,
  type MyAiUsageResponse,
  myAiUsageResponseSchema,
  personalRoutePurposeSchema,
  setAiConnectionRouteRequestSchema,
  setAiPrivacyRequestSchema,
  testAiConnectionRequestSchema,
  updateAiConnectionFieldsSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

import { formatMicroUsd } from './ai-runs.js';

/**
 * One's own AI provider connections (issue #406, stage 2, ADR-129).
 *
 * A token may hand a key in, never get one out: no answer here carries it,
 * because the REST routes behind them have no field that could. The tools
 * that take a key, and the tests that send one to a provider, stay off the
 * built-in AI's surface (`SURFACE_EXEMPT`), and the API refuses them from a
 * run's service token as well: a key typed into a chat would sit in a
 * conversation, a run's context and a provider's logs.
 */

const PROVIDER_NAMES: Record<string, string> = {
  openrouter: 'OpenRouter',
  synthetic: 'Synthetic',
  cline: 'Cline',
  elevenlabs: 'ElevenLabs',
};

const STATUS_WORDS: Record<string, string> = {
  ACTIVE: 'aktiv',
  DISABLED: 'abgeschaltet',
  REVOKED: 'widerrufen',
};

const PROBLEM_WORDS: Record<string, string> = {
  invalid_key: 'der Anbieter kennt den Schlüssel nicht oder hat ihn gesperrt',
  no_credits: 'auf dem Konto ist kein Guthaben mehr',
  rate_limited: 'der Anbieter nimmt gerade keine Anfragen an (Grenze erreicht)',
  unreachable: 'der Anbieter antwortet nicht',
  not_testable: 'für diesen Anbieter gibt es keine kostenlose Prüfung',
};

function describeConnection(connection: AiConnection): string {
  const provider = PROVIDER_NAMES[connection.provider] ?? connection.provider;
  const hint = connection.hint === '' ? '' : `, endet auf …${connection.hint}`;
  const used =
    connection.lastUsedAt === null
      ? 'noch nie benutzt'
      : `zuletzt benutzt ${connection.lastUsedAt}`;
  return (
    `- ${connection.label} (${connection.id}): ${provider}${hint}, ` +
    `${STATUS_WORDS[connection.status] ?? connection.status}, ${used}`
  );
}

function describeTest(result: AiConnectionTestResponse): string {
  if (!result.ok) {
    return `Prüfung fehlgeschlagen: ${PROBLEM_WORDS[result.problem ?? ''] ?? result.problem}.`;
  }
  const quota = result.quota;
  if (quota === null) return 'Der Schlüssel wird angenommen.';
  const unit = { usd: 'USD', requests: 'Anfragen', characters: 'Zeichen' }[quota.unit];
  const parts = [
    quota.limit === null ? null : `Grenze ${quota.limit} ${unit}`,
    quota.used === null ? null : `verbraucht ${quota.used} ${unit}`,
    quota.remaining === null ? null : `übrig ${quota.remaining} ${unit}`,
    quota.renewsAt === null ? null : `erneuert sich ${quota.renewsAt}`,
  ].filter((part) => part !== null);
  return parts.length === 0
    ? 'Der Schlüssel wird angenommen.'
    : `Der Schlüssel wird angenommen. ${parts.join(', ')}.`;
}

export const aiConnectionsTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connections',
  description:
    'Listet die eigenen KI-Anbieter-Verbindungen dieses Kontos (OpenRouter, Synthetic, Cline, ElevenLabs nur zum Vorlesen): ' +
    'Name, Anbieter, Zustand, die letzten vier Zeichen des Schlüssels und wann sie zuletzt bezahlt ' +
    'hat, dazu die Reihenfolge für den Chat (die erste passende Verbindung antwortet, die ' +
    'folgenden springen ein, wenn sie vor der Antwort ablehnt). Ein Schlüssel steht nie darin. ' +
    'Ohne eigene Verbindung läuft der Chat über den Arbeitsbereich oder die Installation.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/ai-connections',
      responseSchema: aiConnectionListResponseSchema,
    });
    const chat = result.routes.find((route) => route.purpose === 'chat')?.connectionIds ?? [];
    const order =
      chat.length === 0
        ? 'Keine Reihenfolge für den Chat festgelegt: nichts springt ein.'
        : `Reihenfolge für den Chat: ${chat.join(' → ')}`;
    return {
      text:
        result.connections.length === 0
          ? 'Keine eigenen KI-Verbindungen. Anlegen geht unter Einstellungen → KI-Anbieter oder mit exo_ai_connection_create.'
          : `${result.connections.length} eigene KI-Verbindung(en):\n${result.connections
              .map(describeConnection)
              .join('\n')}\n${order}`,
      data: result,
    };
  },
});

export const aiConnectionTestTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connection_test',
  description:
    'Prüft einen KI-Schlüssel, ohne ihn zu speichern (provider und secret), oder den gespeicherten ' +
    'Schlüssel einer eigenen Verbindung (connectionId). Die Prüfung kostet nichts: OpenRouter ' +
    'nennt, was der Schlüssel noch ausgeben darf, Synthetic das Kontingent des Abos. Cline hat ' +
    'keine kostenlose Prüfung.',
  inputSchema: z.union([z.object({ connectionId: idSchema }), testAiConnectionRequestSchema]),
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result =
      'connectionId' in input
        ? await client.request({
            method: 'POST',
            path: `/api/me/ai-connections/${encodeURIComponent(input.connectionId)}/test`,
            responseSchema: aiConnectionTestResponseSchema,
          })
        : await client.request({
            method: 'POST',
            path: '/api/me/ai-connections/test',
            body: input,
            responseSchema: aiConnectionTestResponseSchema,
          });
    return { text: describeTest(result), data: result };
  },
});

export const aiConnectionCreateTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connection_create',
  description:
    'Legt eine eigene KI-Verbindung an: Anbieter (openrouter, synthetic, cline, elevenlabs nur zum Vorlesen), Schlüssel und ' +
    'optional ein Name. Der Schlüssel wird verschlüsselt gespeichert und lässt sich danach nicht ' +
    'mehr lesen. Die Verbindung bezahlt ab dann die eigenen Chats mit Modellen dieses Anbieters, ' +
    'nie die von jemand anderem. Vorher mit exo_ai_connection_test prüfen.',
  inputSchema: createAiConnectionRequestSchema,
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: true,
  target: (input) => `ai-connection:${input.provider}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/ai-connections',
      body: input,
      responseSchema: aiConnectionResponseSchema,
    });
    return {
      text: `Angelegt: ${result.connection.label} (${result.connection.id}).`,
      data: result,
    };
  },
});

export const aiConnectionUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connection_update',
  description:
    'Ändert eine eigene KI-Verbindung: Name (label), Zustand (status: ACTIVE oder DISABLED) oder ' +
    'den Schlüssel (secret, ersetzt den alten). Eine abgeschaltete Verbindung bezahlt nichts mehr, ' +
    'auch keine Anfrage, die schon wartet; der Chat für ihren Anbieter wird dann abgelehnt, bis sie ' +
    'wieder eingeschaltet oder gelöscht ist.',
  inputSchema: updateAiConnectionFieldsSchema
    .extend({ connectionId: idSchema })
    .refine((input) => !aiConnectionUpdateIsEmpty(input), {
      message: 'Name at least one of label, status and secret',
    }),
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: true,
  target: (input) => `ai-connection:${input.connectionId}`,
  async execute(client, input) {
    const { connectionId, ...body } = input;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/me/ai-connections/${encodeURIComponent(connectionId)}`,
      body,
      responseSchema: aiConnectionResponseSchema,
    });
    return { text: `Geändert:\n${describeConnection(result.connection)}`, data: result };
  },
});

export const aiConnectionDeleteTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connection_delete',
  description:
    'Löscht eine eigene KI-Verbindung samt Schlüssel und nimmt sie aus der Reihenfolge. Eine ' +
    'Anfrage, die schon für sie wartete, wird abgelehnt statt über einen anderen Schlüssel zu ' +
    'laufen; danach läuft der Chat wieder über den Arbeitsbereich oder die Installation.',
  inputSchema: z.object({ connectionId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: true,
  // The stored key goes with it, as a calendar's password does (issue #379).
  destructive: true,
  target: (input) => `ai-connection:${input.connectionId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/me/ai-connections/${encodeURIComponent(input.connectionId)}`,
      responseSchema: deleteAiConnectionResponseSchema,
    });
    return { text: `Gelöscht: ${result.id}.`, data: result };
  },
});

export const aiConnectionRouteSetTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_connection_route_set',
  description:
    'Legt die Reihenfolge der eigenen KI-Verbindungen für einen Zweck fest (purpose: chat). Die ' +
    'erste Verbindung, deren Anbieter das gewählte Modell bedient, antwortet; lehnt sie vor der ' +
    'Antwort ab (Kontingent, Grenze, Ausfall), springen die folgenden der Reihe nach ein, mit dem ' +
    'entsprechenden Modell ihres Anbieters. Nie springt ein Schlüssel des Arbeitsbereichs oder der ' +
    'Installation ein. Eine leere Liste heißt: nichts springt ein.',
  inputSchema: setAiConnectionRouteRequestSchema.extend({ purpose: personalRoutePurposeSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: true,
  target: (input) => `ai-connection-route:${input.purpose}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: `/api/me/ai-connections/routes/${encodeURIComponent(input.purpose)}`,
      body: { connectionIds: input.connectionIds },
      responseSchema: aiConnectionRouteResponseSchema,
    });
    return {
      text:
        result.route.connectionIds.length === 0
          ? 'Reihenfolge geleert: nichts springt ein.'
          : `Reihenfolge für ${result.route.purpose}: ${result.route.connectionIds.join(' → ')}`,
      data: result,
    };
  },
});

function costLine(cost: { measuredMicroUsd: number; estimatedMicroUsd: number }): string {
  const total = cost.measuredMicroUsd + cost.estimatedMicroUsd;
  return cost.estimatedMicroUsd > 0
    ? `${formatMicroUsd(total)} (davon ${formatMicroUsd(cost.estimatedMicroUsd)} geschätzt)`
    : formatMicroUsd(total);
}

const OTHER_PAYER_WORDS: Record<string, string> = {
  WORKSPACE: 'vom Arbeitsbereich bezahlt',
  SYSTEM: 'von der Installation bezahlt',
};

function describeMyUsage(usage: MyAiUsageResponse): string {
  const lines = [`Eigene KI-Nutzung von ${usage.from} bis ${usage.to}`];
  if (usage.byConnection.length === 0) {
    lines.push('Keine eigene Verbindung hat in diesem Zeitraum etwas bezahlt.');
  } else {
    lines.push('Nach eigener Verbindung:');
    for (const row of usage.byConnection) {
      const name = row.label === null ? `gelöschte Verbindung ${row.connectionId}` : row.label;
      lines.push(
        `- ${name} (${PROVIDER_NAMES[row.provider ?? ''] ?? row.provider ?? 'unbekannt'}): ` +
          `${String(row.runs)} Läufe, ${costLine(row.cost)}, Tokens ${String(row.tokens.input)} ` +
          `hinein, ${String(row.tokens.output)} hinaus`,
      );
    }
  }
  for (const row of usage.others) {
    const who =
      row.scope === null
        ? 'ohne erfassten Kostenträger'
        : (OTHER_PAYER_WORDS[row.scope] ?? row.scope);
    lines.push(`- Eigene Läufe ${who}: ${String(row.runs)}, ${costLine(row.cost)}`);
  }
  return lines.join('\n');
}

/**
 * One's own usage by the connection that paid (issue #406, stage 4). Only the
 * caller's runs and only their own connections are named; what a workspace or
 * the deployment paid for their runs is a sum without a name.
 */
export const aiUsageMineTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_usage_mine',
  description:
    'Wertet die eigene KI-Nutzung über einen Zeitraum aus, je eigener KI-Verbindung: Läufe, ' +
    'Tokens und Kosten (gemeldet und geschätzt getrennt), dazu, was Arbeitsbereich oder ' +
    'Installation für die eigenen Läufe bezahlt haben. Ohne Angabe die letzten 30 Tage. Nennt ' +
    'nie die Verbindungen anderer Personen. Das Kontingent beim Anbieter selbst nennt ' +
    'exo_ai_connection_test.',
  inputSchema: z.object({
    from: z.string().datetime().optional().describe('ISO-Zeitpunkt, Beginn des Zeitraums'),
    to: z.string().datetime().optional().describe('ISO-Zeitpunkt, Ende des Zeitraums (exklusiv)'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const usage = await client.request({
      method: 'GET',
      path: '/api/me/ai-usage',
      query: { from: input.from, to: input.to },
      responseSchema: myAiUsageResponseSchema,
    });
    return { text: describeMyUsage(usage), data: usage };
  },
});

const RETENTION_WORDS: Record<string, string> = {
  deleted_after_request: 'laut Anbieter nach der Anfrage gelöscht',
  depends_on_routed_provider: 'hängt vom Anbieter ab, an den weitergeleitet wird',
};
const TRAINING_WORDS: Record<string, string> = {
  no: 'laut Anbieter kein Training',
  depends_on_routed_provider: 'hängt vom Anbieter ab, an den weitergeleitet wird',
};

/** Whose key pays in a workspace, and what to do where nobody's does (issue #418). */
function describePayer(workspace: NonNullable<AiPrivacyResponse['workspace']>): string {
  if (workspace.deploymentKeyAllowed) {
    return workspace.workspaceKey
      ? 'Der Arbeitsbereich hat einen eigenen KI-Schlüssel; für Hintergrundarbeit zahlt der Schlüssel der Installation.'
      : 'Der Arbeitsbereich hat keinen eigenen KI-Schlüssel; dann zahlt der Schlüssel der Installation.';
  }
  return workspace.workspaceKey
    ? 'Der Schlüssel der Installation darf hier nicht zahlen. Es zahlen die eigene Verbindung der Person und der Schlüssel des Arbeitsbereichs.'
    : 'Der Schlüssel der Installation darf hier nicht zahlen, und der Arbeitsbereich hat keinen eigenen. KI geht nur mit einer eigenen Verbindung der Person (Einstellungen, KI-Anbieter); Hintergrundarbeit ruht, bis der Besitzer in den Arbeitsbereich-Einstellungen unter „KI“ einen Schlüssel einträgt.';
}

function describePrivacy(privacy: AiPrivacyResponse): string {
  const list = (providers: readonly string[] | null) =>
    providers === null
      ? 'alle Anbieter'
      : providers.map((provider) => PROVIDER_NAMES[provider] ?? provider).join(', ');
  const lines = [`Deine Aufträge dürfen sehen: ${list(privacy.allowedProviders)}.`];
  if (privacy.workspace !== null) {
    lines.push(
      `Inhalte des Arbeitsbereichs dürfen sehen: ${list(privacy.workspace.allowedProviders)}.`,
      describePayer(privacy.workspace),
    );
  }
  lines.push('Datenverarbeitung laut Anbieter (keine Rechtsberatung):');
  for (const entry of privacy.providers) {
    const info = entry.dataProcessing;
    const parts = [
      info.processingCountry === null
        ? 'Land nicht erfasst'
        : `Verarbeitung in ${info.processingCountry}`,
      info.promptRetention === null
        ? 'Speicherung nicht erfasst'
        : (RETENTION_WORDS[info.promptRetention] ?? info.promptRetention),
      info.training === null
        ? 'Training nicht erfasst'
        : (TRAINING_WORDS[info.training] ?? info.training),
      info.readOn === null ? 'noch nicht nachgelesen' : `gelesen am ${info.readOn}`,
    ];
    lines.push(`- ${PROVIDER_NAMES[entry.provider] ?? entry.provider}: ${parts.join(', ')}`);
  }
  return lines.join('\n');
}

/**
 * Which providers may see one's work and a workspace's content (issue #406,
 * stage 4). Reading is on both surfaces: a run that was refused for a
 * provider can say why.
 */
export const aiPrivacyTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_privacy',
  description:
    'Sagt, welche KI-Anbieter (OpenRouter, Synthetic, Cline, ElevenLabs) die eigenen Aufträge sehen dürfen ' +
    'und, mit workspaceId, welche die Inhalte dieses Arbeitsbereichs sehen dürfen. Beide Listen ' +
    'gelten zusammen; eine Anfrage an einen nicht erlaubten Anbieter wird abgelehnt und nie an ' +
    'einen anderen weitergegeben. Dazu je Anbieter, was er laut eigenen Angaben mit den Daten ' +
    'macht (Land, Speicherung, Training, Stand).',
  inputSchema: z.object({
    workspaceId: idSchema.optional().describe('Arbeitsbereich, dessen Liste dazu gelesen wird'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const privacy = await client.request({
      method: 'GET',
      path: '/api/me/ai-privacy',
      query: { workspaceId: input.workspaceId },
      responseSchema: aiPrivacyResponseSchema,
    });
    return { text: describePrivacy(privacy), data: privacy };
  },
});

/**
 * Sets which providers may see one's own work. MCP only: a run of the
 * built-in AI must not widen or narrow it (`SURFACE_EXEMPT`), and the API
 * refuses it from a run's service token as well. A workspace's list is a
 * workspace setting its owner or admin sets in the browser.
 */
export const aiPrivacySetTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_privacy_set',
  description:
    'Legt fest, welche KI-Anbieter die eigenen Aufträge sehen dürfen: eine Liste aus ' +
    'openrouter, synthetic, cline und elevenlabs, oder null für alle (wie ohne Einstellung). Gilt für jede ' +
    'Anfrage, die für dich läuft, zusammen mit der Liste des Arbeitsbereichs.',
  inputSchema: setAiPrivacyRequestSchema,
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: true,
  target: () => 'ai-privacy:own',
  async execute(client, input) {
    const privacy = await client.request({
      method: 'PATCH',
      path: '/api/me/ai-privacy',
      body: input,
      responseSchema: aiPrivacyResponseSchema,
    });
    return { text: describePrivacy(privacy), data: privacy };
  },
});

export const AI_CONNECTION_TOOLS: readonly AnyToolDefinition[] = [
  aiConnectionsTool,
  aiConnectionTestTool,
  aiConnectionCreateTool,
  aiConnectionUpdateTool,
  aiConnectionDeleteTool,
  aiConnectionRouteSetTool,
  aiUsageMineTool,
  aiPrivacyTool,
  aiPrivacySetTool,
];
