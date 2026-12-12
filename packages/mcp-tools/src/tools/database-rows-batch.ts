import { z } from 'zod';

import {
  databaseRowIdsRequestSchema,
  databaseRowsResponseSchema,
  duplicateDatabaseRowsResponseSchema,
  idSchema,
  trashDatabaseRowsResponseSchema,
  updateDatabaseRowsRequestSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Several rows of one database at once (issue #244): what the selection bar
 * of a table does, for an agent. Each is one request, and the server checks
 * every row before it changes any, so a refusal changes nothing.
 */

const SELECTION =
  'rowIds sind die Kennungen der Zeilen (höchstens 100), alle aus der Datenbank documentId. ' +
  'Gehört eine nicht dazu oder liegt sie im Papierkorb, passiert gar nichts (database_rows_not_found nennt sie).';

const rowsUpdateInputSchema = z
  .object({ documentId: idSchema })
  .extend(updateDatabaseRowsRequestSchema.shape);

export const databaseRowsUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_rows_update',
  description:
    'Setzt dieselben Spaltenwerte in mehreren Zeilen einer Datenbank auf einmal, z. B. Status ' +
    '"erledigt" für zwölf Zeilen. Werte wie bei exo_database_row_update (Spalte per Kennung oder Name, ' +
    'Auswahl per Options-Kennung oder Beschriftung, auch als Objekt { "Status": "Erledigt" }); ' +
    'alles oder nichts: ein Wert, der sich nicht eindeutig auflösen lässt, ändert keine Zeile. ' +
    SELECTION,
  inputSchema: rowsUpdateInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/documents/${documentId}/rows/values`,
      body,
      responseSchema: databaseRowsResponseSchema,
    });
    return {
      text: `${result.rows.length} Zeile(n) aktualisiert: ${titles(result.rows)}`,
      data: result,
    };
  },
});

const rowsInputSchema = z
  .object({ documentId: idSchema })
  .extend(databaseRowIdsRequestSchema.shape);

export const databaseRowsTrashTool: AnyToolDefinition = defineTool({
  name: 'exo_database_rows_trash',
  description:
    'Legt mehrere Zeilen einer Datenbank in den Papierkorb, wie exo_page_archive es für eine ' +
    'Seite tut: Unterseiten einer Zeile gehen mit, jede Zeile lässt sich mit exo_page_restore ' +
    'einzeln zurückholen. ' +
    SELECTION,
  inputSchema: rowsInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/rows/trash`,
      body,
      responseSchema: trashDatabaseRowsResponseSchema,
    });
    const lines = result.archived.map((entry) => `- ${entry.title} (id: ${entry.id})`);
    return {
      text: `${result.archived.length} Seite(n) im Papierkorb:\n${lines.join('\n')}`,
      data: result,
    };
  },
});

export const databaseRowsDuplicateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_rows_duplicate',
  description:
    'Dupliziert Zeilen einer Datenbank: jede Kopie steht direkt unter ihrer Zeile, mit ' +
    'demselben Titel, Symbol, Titelbild, Text und denselben Werten, aber ohne Verbindung zum ' +
    'Original. Die Dateien einer Dateien-Spalte werden als eigene Dateien der Kopie mitkopiert ' +
    '(samt gelesenem Text); copiedFiles nennt je Datei die neue Kennung. ' +
    SELECTION,
  inputSchema: rowsInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/rows/duplicate`,
      body,
      responseSchema: duplicateDatabaseRowsResponseSchema,
    });
    return {
      text: `${result.rows.length} Kopie(n) angelegt: ${titles(result.rows)}${copiedFilesText(result.copiedFiles)}`,
      data: result,
    };
  },
});

/** The copied files of FILES cells, one line each: old id to new id. */
export function copiedFilesText(
  files: readonly { rowId: string; sourceAttachmentId: string; attachmentId: string }[],
): string {
  if (files.length === 0) return '';
  const lines = files.map(
    (file) => `- ${file.sourceAttachmentId} -> ${file.attachmentId} (Zeile ${file.rowId})`,
  );
  return `\n${files.length} Datei(en) mitkopiert:\n${lines.join('\n')}`;
}

function titles(rows: readonly { document: { id: string; title: string } }[]): string {
  return rows.map((row) => `${row.document.title} (id: ${row.document.id})`).join(', ');
}

export const DATABASE_ROW_BATCH_TOOLS: readonly AnyToolDefinition[] = [
  databaseRowsUpdateTool,
  databaseRowsTrashTool,
  databaseRowsDuplicateTool,
];
