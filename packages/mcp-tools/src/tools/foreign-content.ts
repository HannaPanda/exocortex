import { z } from 'zod';

import {
  FOREIGN_CONTENT_KINDS,
  FOREIGN_CONTENT_STATES,
  type ForeignContentEntry,
  type ForeignContentKind,
  type ForeignContentReason,
  idSchema,
  listForeignContentResponseSchema,
  revokeForeignMarkResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Stored foreign text, from an agent's side (issue #430, ADR-096 addendum).
 *
 * The list the settings show under "Fremdinhalte": files, appointments of a
 * connected calendar and values an AI fill wrote from foreign material, each
 * with why it counts as foreign and whether the person marked it as safe.
 * Withdrawing a mark is a tool too, because it only tightens. Setting one is
 * deliberately not: it would let whoever holds a token, or a run that has
 * just read the document, lift the lock that protects the person from that
 * document (`foreign_mark_human_only`).
 */

const KIND_LABEL: Record<ForeignContentKind, string> = {
  file: 'Datei',
  appointment: 'Termin',
  ai_cell: 'KI-Wert',
};

const REASON_LABEL: Record<ForeignContentReason, string> = {
  not_own: 'von jemand anderem hochgeladen oder korrigiert',
  fetched: 'aus dem Web geholt',
  unscreened: 'noch nicht auf Anweisungen an eine KI geprüft',
  flagged: 'bei der Prüfung aufgefallen',
  screen_failed: 'Prüfung nicht möglich',
  calendar: 'aus einem verbundenen Kalender',
  ai_fill: 'von der KI aus Fremdinhalt geschrieben',
};

function describeEntry(entry: ForeignContentEntry): string {
  const where =
    entry.column === null ? entry.place.title : `${entry.place.title}, Spalte ${entry.column}`;
  const mark =
    entry.mark === null
      ? 'nicht als sicher markiert'
      : entry.mark.valid
        ? `als sicher markiert am ${entry.mark.markedAt} (Markierung ${entry.mark.id})`
        : `Markierung ${entry.mark.id} gilt nicht mehr, der Inhalt hat sich seitdem geändert`;
  return (
    `- ${KIND_LABEL[entry.kind]} „${entry.label}“ (${entry.subjectId}) in ${entry.workspace.name}, ` +
    `${where}: ${REASON_LABEL[entry.reason]}; ${mark}.`
  );
}

const listTool = defineTool({
  name: 'exo_foreign_content',
  description:
    'Listet, was für die eigenen KI-Läufe als Fremdinhalt gilt und deshalb das Schreiben sperrt: ' +
    'Dateien (von anderen hochgeladen, aus dem Web geholt oder bei der Prüfung aufgefallen), ' +
    'Termine aus verbundenen Kalendern und Werte, die die KI aus Fremdinhalt in eine Spalte ' +
    'geschrieben hat. Mit Grund, Ort und ob die Person den Eintrag als sicher markiert hat. ' +
    'Nur lesbare Einträge, neueste zuerst, seitenweise. Als sicher markieren kann nur die ' +
    'Person selbst im Browser (Einstellungen, Fremdinhalte), kein Werkzeug.',
  inputSchema: z.object({
    kind: z.enum(FOREIGN_CONTENT_KINDS).optional().describe('nur Dateien, Termine oder KI-Werte'),
    q: z.string().max(200).optional().describe('Wörter im Namen, im Ort oder in der Spalte'),
    workspaceId: idSchema.optional().describe('nur dieser Arbeitsbereich'),
    state: z
      .enum(FOREIGN_CONTENT_STATES)
      .optional()
      .describe('all (Standard), marked: mit Markierung, unmarked: ohne'),
    cursor: z.string().optional().describe('nextCursor der vorigen Antwort'),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/foreign-content',
      query: {
        kind: input.kind,
        q: input.q,
        workspaceId: input.workspaceId,
        state: input.state,
        cursor: input.cursor,
        limit: input.limit,
      },
      responseSchema: listForeignContentResponseSchema,
    });
    if (result.entries.length === 0) {
      return { text: 'Keine Fremdinhalte gefunden.', data: result };
    }
    const more =
      result.nextCursor === null ? '' : `\n\nWeitere Einträge mit cursor ${result.nextCursor}.`;
    return { text: result.entries.map(describeEntry).join('\n') + more, data: result };
  },
});

const revokeTool = defineTool({
  name: 'exo_foreign_mark_revoke',
  description:
    'Nimmt eine Markierung „Ist sicher“ der Person zurück (die id aus exo_foreign_content). ' +
    'Danach gilt der Eintrag für ihre KI-Läufe wieder als Fremdinhalt. Setzen kann eine ' +
    'Markierung nur die Person selbst im Browser.',
  inputSchema: z.object({
    markId: idSchema.describe('mark.id aus exo_foreign_content'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: true,
  target: (input) => input.markId,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/me/foreign-content/marks/${input.markId}`,
      responseSchema: revokeForeignMarkResponseSchema,
    });
    return {
      text: 'Markierung zurückgenommen. Der Eintrag gilt wieder als Fremdinhalt.',
      data: result,
    };
  },
});

export const FOREIGN_CONTENT_TOOLS: readonly AnyToolDefinition[] = [listTool, revokeTool];
