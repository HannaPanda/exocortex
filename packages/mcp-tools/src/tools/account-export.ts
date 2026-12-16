import { z } from 'zod';

import {
  type AccountExport,
  accountExportListResponseSchema,
  accountExportSchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * The export of one's own data, from an agent's side (issue #150, ADR-128).
 *
 * The whole loop the settings dialog has: start one, see how far it got, and
 * the address of the archive once it is ready. The archive itself is a ZIP
 * file, which no tool answer carries; the address is fetched with the same
 * credential the agent already holds (`Authorization: Bearer`), or opened in
 * the browser by the person. A credential confined to pages or to one
 * workspace is refused by the API (`account_export_confined`): an export is
 * the whole account.
 */

const STATUS_LABEL: Record<AccountExport['status'], string> = {
  pending: 'wartet',
  running: 'läuft',
  ready: 'fertig',
  failed: 'fehlgeschlagen',
  expired: 'abgelaufen',
};

function describeSize(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024 * 1024) return `, ${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `, ${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function describeAccountExport(entry: AccountExport): string {
  const parts = [
    `Export ${entry.id}: ${STATUS_LABEL[entry.status]}, angefordert ${entry.requestedAt}` +
      describeSize(entry.byteSize),
  ];
  if (entry.counts !== null) {
    const counted = Object.entries(entry.counts)
      .filter(([, count]) => count > 0)
      .map(([name, count]) => `${name} ${count}`);
    if (counted.length > 0) parts.push(`Inhalt: ${counted.join(', ')}`);
  }
  if (entry.downloadPath !== null && entry.expiresAt !== null) {
    parts.push(
      `Herunterladen bis ${entry.expiresAt}: GET ${entry.downloadPath} mit derselben Anmeldung ` +
        '(im Browser oder mit Authorization: Bearer).',
    );
  }
  if (entry.status === 'failed') parts.push(`Grund: ${entry.errorCode ?? 'unbekannt'}`);
  if (entry.status === 'pending' || entry.status === 'running') {
    parts.push('Mit exo_account_export_get und dieser id nachsehen, ob er fertig ist.');
  }
  return parts.join('\n');
}

const startTool = defineTool({
  name: 'exo_account_export_start',
  description:
    'Startet einen Export der eigenen Daten dieses Kontos (Datenauskunft): Kontodaten, ' +
    'Einstellungen, Sitzungen, Token- und Geräte-Metadaten ohne Geheimnisse, Mitgliedschaften, ' +
    'Freigaben, eigene Anmerkungen an Seiten, eigene KI-Chats, KI-Läufe mit Modell, Tokens und Kosten, ' +
    'Kalenderkonten ohne Passwort, eine Liste der eigenen Uploads und die selbst angelegten ' +
    'Seiten als Markdown. Läuft im Hintergrund und ergibt eine ZIP-Datei, die eine Woche lang ' +
    'herunterzuladen ist. Läuft schon einer, kommt dieser zurück. Höchstens fünf am Tag.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'account-export',
  async execute(client) {
    const entry = await client.request({
      method: 'POST',
      path: '/api/me/data-exports',
      body: {},
      responseSchema: accountExportSchema,
    });
    return { text: describeAccountExport(entry), data: entry };
  },
});

const getTool = defineTool({
  name: 'exo_account_export_get',
  description:
    'Wie weit ein Export der eigenen Daten ist: wartet, läuft, fertig, fehlgeschlagen oder ' +
    'abgelaufen, mit Größe, Anzahl der Einträge je Teil und, solange er fertig ist, der Adresse ' +
    'der ZIP-Datei und bis wann sie gilt.',
  inputSchema: z.object({
    exportId: idSchema.describe('die id aus exo_account_export_start oder exo_account_export_list'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client, input) {
    const entry = await client.request({
      method: 'GET',
      path: `/api/me/data-exports/${input.exportId}`,
      responseSchema: accountExportSchema,
    });
    return { text: describeAccountExport(entry), data: entry };
  },
});

const listTool = defineTool({
  name: 'exo_account_export_list',
  description:
    'Die letzten Exporte der eigenen Daten dieses Kontos, neueste zuerst, mit Stand und ' +
    'Download-Adresse der fertigen, und wie viele heute noch angefordert werden können.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/data-exports',
      responseSchema: accountExportListResponseSchema,
    });
    const head = `Heute noch ${result.remainingToday} Exporte möglich.`;
    if (result.exports.length === 0) {
      return { text: `Noch kein Export angefordert. ${head}`, data: result };
    }
    return {
      text: [head, '', ...result.exports.map(describeAccountExport)].join('\n\n'),
      data: result,
    };
  },
});

export const ACCOUNT_EXPORT_TOOLS: readonly AnyToolDefinition[] = [startTool, getTool, listTool];
