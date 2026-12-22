import { z } from 'zod';

import {
  createDatabaseRowRequestSchema,
  type DatabaseProperty,
  type DatabaseRow,
  databaseRowSchema,
  type DocumentRowResponse,
  documentRowResponseSchema,
  idSchema,
  paginationSchema,
  queryDatabaseRowsRequestSchema,
  queryDatabaseRowsResponseSchema,
  updateDatabaseRowValuesRequestSchema,
} from '@exocortex/contracts';

import { renderMarkdownTable } from '../format.js';
import { databasePropertyListResponseSchema } from '../local-schemas.js';
import { type AnyToolDefinition, defineTool, foreignTextResult } from '../tool.js';

import {
  cellColumnsOf,
  describeWrittenValues,
  formatRow,
  formatRowCell,
} from './database-cells.js';

/**
 * Reading and writing the rows of a database, one at a time: the query, a
 * row's values, a new row and a change to one. Split out of `databases.ts`
 * when issue #383 taught them to name columns and choices.
 */

const MAX_QUERY_ROWS = 50;

/** The table's headers: each column by name, the id beside it (issue #383). */
function propertyLabelsFor(
  rows: readonly DatabaseRow[],
  properties: readonly DatabaseProperty[],
): string[] {
  const names = new Map(properties.map((p) => [p.id, p.name] as const));
  return (
    rows[0]?.values.map((v) => {
      const name = names.get(v.propertyId);
      return name === undefined ? v.propertyId : `${name} (${v.propertyId})`;
    }) ?? []
  );
}

/**
 * How a write names its values (issue #383), shared by the three tools that
 * write them; the server resolves every name the same way.
 */
export const ROW_VALUES_DESCRIPTION =
  'Werte als Liste [{ "propertyId": "<Spalte>", "value": … }] oder als Objekt { "<Spalte>": <Wert> }. ' +
  'Eine Spalte lässt sich per Kennung oder Name nennen, eine Auswahl (SELECT, MULTI_SELECT) per Options-Kennung ' +
  'oder Beschriftung, z. B. { "Status": "Erledigt", "Genre": ["Science Fiction", "Action"] }. Groß- und ' +
  'Kleinschreibung und Leerraum zählen nicht, sonst muss der Name genau passen. Passt er auf mehrere, wird ' +
  'abgelehnt (database_property_ambiguous, database_option_ambiguous) und die Kandidaten genannt; eine unbekannte ' +
  'Spalte oder Option ebenso (database_property_unknown, database_option_unknown, mit allen Spalten bzw. Optionen). ' +
  'Eine Option wird beim Schreiben nie angelegt, dafür gibt es exo_database_option_create. Eine Ablehnung ändert ' +
  'nichts, auch an keinem anderen Wert. null oder "" leert eine Auswahl. Die Antwort nennt die gespeicherten Werte ' +
  '(Auswahl als Kennung, in options mit Beschriftung), ein Kontrollaufruf ist nicht nötig. ';

const databaseQueryInputSchema = z
  .object({ documentId: idSchema })
  .extend(queryDatabaseRowsRequestSchema.shape)
  // A person's view reads up to 500 rows at once; an answer to a model is
  // shown to it whole in its context, so it stays at the usual hundred.
  .extend({ limit: paginationSchema.shape.limit });

export const databaseQueryTool: AnyToolDefinition = defineTool({
  name: 'exo_database_query',
  description:
    'Fragt Zeilen einer Datenbank ab, optional über eine gespeicherte Ansicht oder ad-hoc-Filter ' +
    'und -Sortierung (sorts in Prioritätsfolge, "title" sortiert nach dem Zeilennamen; mit viewId ' +
    'gilt die Sortierung der Ansicht). In filters und sorts darf propertyId die Kennung oder der Name ' +
    'der Spalte sein, ein Filterwert einer Auswahlspalte die Options-Kennung oder Beschriftung, z. B. ' +
    '{ "propertyId": "Status", "operator": "equals", "value": "Erledigt" }; aufgelöst wird wie beim ' +
    'Schreiben, Unbekanntes oder Mehrdeutiges wird mit den Kandidaten abgelehnt. In data stehen Auswahlwerte ' +
    'als Kennung, ihre Beschriftungen je Zeile in options; die Tabelle zeigt Spaltennamen und Beschriftungen. ' +
    'Personen (PERSON, erstellt/geändert von) stehen mit Namen und Kennung da, Dateien mit Namen.',
  inputSchema: databaseQueryInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: false,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const [result, properties] = await Promise.all([
      client.request({
        method: 'POST',
        path: `/api/documents/${documentId}/rows/query`,
        body,
        responseSchema: queryDatabaseRowsResponseSchema,
      }),
      client.request({
        method: 'GET',
        path: `/api/documents/${documentId}/properties`,
        responseSchema: databasePropertyListResponseSchema,
      }),
    ]);
    const columns = cellColumnsOf(properties.properties);
    const capped = result.rows.slice(0, MAX_QUERY_ROWS);
    const headers = ['Titel', ...propertyLabelsFor(capped, properties.properties)];
    const text =
      capped.length === 0
        ? 'Keine Zeilen gefunden.'
        : renderMarkdownTable(
            headers,
            capped.map((row) => formatRow(row, columns)),
          ) +
          (result.rows.length > MAX_QUERY_ROWS
            ? `\n\n… ${result.rows.length - MAX_QUERY_ROWS} weitere Zeile(n) nicht angezeigt (gekürzt).`
            : '');
    // A calendar's appointments, an AI fill's answer from a file (issue
    // #425): the built-in AI reads the table as foreign text.
    return { text, data: result, ...foreignTextResult(result.foreignText) };
  },
});

const databaseRowGetInputSchema = z.object({ documentId: idSchema });

export const databaseRowGetTool: AnyToolDefinition = defineTool({
  name: 'exo_database_row_get',
  description:
    'Liest die Werte einer Seite, die eine Zeile in einer Datenbank ist (ADR-011), mit den Spalten ihrer Datenbank ' +
    '(properties: Name, Typ, Optionen, in deren Reihenfolge): derselbe Stand, den der Kopf der Seite im Browser zeigt; ' +
    'geändert wird mit exo_database_row_update. row: null, wenn die Seite keine Zeile ist (gewöhnliche Seite, ' +
    'Datenbank selbst, Seite auf oberster Ebene). Personen stehen mit Namen neben ihrer Kennung ' +
    '(row.people: id, name, member); wer nicht mehr Mitglied ist, behält seinen Namen, ein gelöschtes Konto nur die Kennung.',
  inputSchema: databaseRowGetInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: false,
  async execute(client, input) {
    const result: DocumentRowResponse = await client.request({
      method: 'GET',
      path: `/api/documents/${input.documentId}/row`,
      responseSchema: documentRowResponseSchema,
    });
    if (result.row === null) {
      return { text: `Seite ${input.documentId} ist keine Datenbankzeile.`, data: result };
    }
    // Named by column, as the page header shows them (issue #254).
    const names = new Map(result.properties.map((p) => [p.id, `${p.name} (${p.id})`] as const));
    const columns = cellColumnsOf(result.properties);
    const row = result.row;
    const lines = row.values.map(
      ({ propertyId, value }) =>
        `- ${names.get(propertyId) ?? propertyId}: ${formatRowCell(row, propertyId, value, columns)}`,
    );
    return {
      text: `${result.row.document.title} (id: ${result.row.document.id})\n${lines.join('\n')}`,
      data: result,
      ...foreignTextResult(result.foreignText),
    };
  },
});

const databaseRowCreateInputSchema = z
  .object({ documentId: idSchema })
  .extend(createDatabaseRowRequestSchema.shape);

export const databaseRowCreateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_row_create',
  description:
    'Legt eine neue Zeile in einer Datenbank an. ' +
    ROW_VALUES_DESCRIPTION +
    'Wird ein Wert abgelehnt, entsteht auch keine Zeile. Eine Eindeutige-ID-Spalte (UNIQUE_ID) bekommt automatisch die nächste Nummer; beim Import lässt sich die bisherige Nummer mitgeben (Zahl oder "DA-123" mit dem Präfix der Spalte), eine schon vergebene wird mit database_unique_id_taken abgelehnt, ohne dass eine Zeile entsteht. Ein Datumswert ist normalerweise ein ISO-String; ist die Eigenschaft ein Zeitraum (isRange), dann { start, end, allDay }. Ein ganzer Tag ist "2026-11-26", ein Zeitpunkt trägt seine Zone: "2026-11-26T12:00:00+01:00" oder "2026-11-26T11:00:00Z". Ohne Zone gilt die Zeitzone der Spalte (config.timeZone), und hat die Spalte keine, UTC.',
  inputSchema: databaseRowCreateInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/rows`,
      body,
      responseSchema: databaseRowSchema,
    });
    const head = `Zeile erstellt: ${result.document.title} (id: ${result.document.id})`;
    if (body.values.length === 0) return { text: head, data: result };
    const properties = await client.request({
      method: 'GET',
      path: `/api/documents/${documentId}/properties`,
      responseSchema: databasePropertyListResponseSchema,
    });
    return {
      text: `${head}\n${describeWrittenValues(result, properties.properties, body.values)}`,
      data: result,
    };
  },
});

const databaseRowUpdateInputSchema = z
  .object({ rowId: idSchema })
  .extend(updateDatabaseRowValuesRequestSchema.shape);

export const databaseRowUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_row_update',
  description:
    'Aktualisiert einzelne Spaltenwerte einer Zeile. ' +
    ROW_VALUES_DESCRIPTION +
    'Eine Eindeutige-ID-Spalte (UNIQUE_ID) ist hier nicht schreibbar. Eine Personen-Spalte (PERSON) ist eine Liste von userIds ' +
    'aus exo_workspace_members; hinzufügen lassen sich nur Mitglieder, wer schon drinsteht, darf bleiben. ' +
    'Eine Dateien-Spalte (FILES) ist eine Liste von Anhangs-Kennungen: ' +
    'entfernen und umsortieren geht hier, eine neue Datei kommt mit exo_attachment_upload, ' +
    'exo_attachment_upload_url oder exo_attachment_upload_ticket mit documentId = Zeile und propertyId = Spalte in die Zelle. ' +
    'Ein Datumswert ist normalerweise ein ISO-String; ist die Eigenschaft ein Zeitraum (isRange), dann { start, end, allDay }. Ein ganzer Tag ist "2026-11-26", ein Zeitpunkt trägt seine Zone: "2026-11-26T12:00:00+01:00" oder "2026-11-26T11:00:00Z". Ohne Zone gilt die Zeitzone der Spalte (config.timeZone), und hat die Spalte keine, UTC.',
  inputSchema: databaseRowUpdateInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.rowId}`,
  async execute(client, input) {
    const { rowId, ...body } = input;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/documents/${rowId}/values`,
      body,
      responseSchema: databaseRowSchema,
    });
    // The columns come with the row's own read, which needs no more right
    // than the write did.
    const described: DocumentRowResponse = await client.request({
      method: 'GET',
      path: `/api/documents/${rowId}/row`,
      responseSchema: documentRowResponseSchema,
    });
    const values = describeWrittenValues(result, described.properties, body.values);
    return {
      text: `Zeile aktualisiert: ${result.document.title} (id: ${result.document.id})\n${values}`,
      data: result,
    };
  },
});
