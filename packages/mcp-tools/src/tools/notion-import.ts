import { z } from 'zod';

import {
  idSchema,
  NOTION_IMPORT_MAX_EXCLUDED,
  NOTION_IMPORT_MAX_PARTS,
  type NotionImport,
  notionImportEntriesResponseSchema,
  type NotionImportEntry,
  notionImportEntryStatusSchema,
  notionImportFileExtensionSchema,
  notionImportListResponseSchema,
  notionImportResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Importing a Notion export (issue #390, ADR-115).
 *
 * The whole loop, as in the browser: the export is uploaded like any file
 * (`exo_attachment_large_upload_*` for a big one, or an upload ticket), then
 * an import is created from it, its preview read, a selection started, the
 * progress and the error list read, and a stopped import cancelled or tried
 * again. Pages arrive below a new page under the target.
 */

const STATUS_WORDS: Record<NotionImport['status'], string> = {
  ANALYZING: 'liest das Archiv',
  READY: 'Vorschau bereit, wartet auf den Start',
  QUEUED: 'wartet auf den Worker',
  RUNNING: 'läuft',
  COMPLETED: 'fertig',
  FAILED: 'abgebrochen mit Fehler',
  CANCELLED: 'abgebrochen',
};

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function describeImport(item: NotionImport): string {
  const lines = [
    `Notion-Import ${item.id}: ${item.status} (${STATUS_WORDS[item.status]})` +
      (item.cancelRequested && item.status === 'RUNNING' ? ', Abbruch angefordert' : ''),
    item.parts.length > 1
      ? `Quelle: ${item.parts.length} Teile: ${item.parts
          .map(
            (part) =>
              `${part.filename} (${megabytes(part.byteSize)}, attachmentId: ${part.attachmentId ?? 'gelöscht'})`,
          )
          .join(', ')}`
      : `Quelle: ${item.source.filename} (${megabytes(item.source.byteSize)}, attachmentId: ${item.source.attachmentId ?? 'gelöscht'})`,
    `Ziel: ${item.targetDocumentId ?? 'oberste Ebene'}; Importseite: ${item.rootDocumentId ?? 'noch nicht angelegt'}${item.rootTitle === null ? '' : ` „${item.rootTitle}“`}`,
  ];
  if (item.analyzedAt !== null) {
    lines.push(
      `Inhalt: ${item.counts.pages} Seiten, ${item.counts.databases} Datenbanken, ${item.counts.folders} Ordner, ` +
        `${item.counts.files} Dateien, ${megabytes(item.counts.bytes)} entpackt` +
        (item.counts.archives > 0
          ? `, ${item.counts.archives} innere Archive ließen sich nicht öffnen (Liste: exo_notion_import_entries)`
          : ''),
    );
  }
  if (item.startedAt !== null || item.status === 'QUEUED') {
    lines.push(
      `Fortschritt: ${item.progress.imported} von ${item.progress.planned} übernommen, ` +
        `${item.progress.failed} fehlgeschlagen, ${item.progress.skipped} übersprungen`,
    );
  }
  if (item.fileTypes.length > 0) {
    lines.push(
      `Dateitypen: ${item.fileTypes
        .map(
          (type) =>
            `${type.extension === '' ? '(ohne Endung)' : type.extension} ${type.count}× ${megabytes(type.bytes)}`,
        )
        .join(', ')}`,
    );
  }
  if (item.errorCode !== null) lines.push(`Fehler: ${item.errorCode}`);
  return lines.join('\n');
}

function describeEntry(entry: NotionImportEntry): string {
  const counts =
    entry.childCount === 0
      ? ''
      : `, darunter ${entry.subtree.pages} Seiten, ${entry.subtree.databases} Datenbanken, ${entry.subtree.files} Dateien`;
  const outcome =
    entry.status === 'PENDING'
      ? ''
      : ` [${entry.status}${entry.errorCode === null ? '' : `: ${entry.errorCode}`}${entry.errorDetail === null ? '' : ` (${entry.errorDetail})`}${entry.documentId === null ? '' : `, Seite ${entry.documentId}`}${entry.attachmentId === null ? '' : `, Anhang ${entry.attachmentId}`}]`;
  return `- ${entry.kind} „${entry.title}“ (id: ${entry.id}, ${megabytes(entry.subtree.bytes)}${counts}${entry.childCount > 0 ? `, ${entry.childCount} direkte Einträge` : ''})${entry.importable ? '' : ' (wird nicht übernommen)'}${outcome}`;
}

export const notionImportCreateTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_create',
  description:
    'Beginnt einen Notion-Import aus einem hochgeladenen Notion-Export (ZIP im Format ' +
    '„Markdown & CSV“, als Anhang dieses Arbeitsbereichs). Der Worker liest das Archiv und ' +
    'legt eine Vorschau an; danach mit exo_notion_import_entries ansehen und mit ' +
    'exo_notion_import_start starten. Ohne targetDocumentId landet der Import unter der ' +
    'Seite, an der die ZIP-Datei hängt. Hat Notion den Export in mehrere ZIP-Dateien geteilt ' +
    '(…-Part-1.zip, …-Part-2.zip), alle hochladen und die weiteren als ' +
    'additionalAttachmentIds nennen: sie werden als ein Export gelesen. Ein ZIP im ZIP wird ' +
    'beim Lesen geöffnet; eines, das sich nicht öffnen lässt, steht mit Grund in der Vorschau.',
  inputSchema: z.object({
    workspaceId: idSchema,
    attachmentId: idSchema.describe('Die hochgeladene ZIP-Datei (bei mehreren Teilen der erste)'),
    additionalAttachmentIds: z
      .array(idSchema)
      .max(NOTION_IMPORT_MAX_PARTS - 1)
      .optional()
      .describe('Die weiteren Teile desselben Exports, ebenfalls hochgeladene ZIP-Dateien'),
    targetDocumentId: idSchema
      .nullable()
      .optional()
      .describe('Seite, unter der die Importseite entsteht; null für die oberste Ebene'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `workspace:${input.workspaceId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${input.workspaceId}/notion-imports`,
      body: {
        attachmentId: input.attachmentId,
        additionalAttachmentIds: input.additionalAttachmentIds,
        targetDocumentId: input.targetDocumentId,
      },
      responseSchema: notionImportResponseSchema,
    });
    return { text: describeImport(result.import), data: result };
  },
});

export const notionImportListTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_list',
  description: 'Listet die eigenen Notion-Importe dieses Arbeitsbereichs, die neuesten zuerst.',
  inputSchema: z.object({ workspaceId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/workspaces/${input.workspaceId}/notion-imports`,
      responseSchema: notionImportListResponseSchema,
    });
    if (result.imports.length === 0) return { text: 'Keine Notion-Importe.', data: result };
    return { text: result.imports.map(describeImport).join('\n\n'), data: result };
  },
});

export const notionImportGetTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_get',
  description:
    'Liest Status, Inhalt und Fortschritt eines Notion-Imports. Während er läuft, regelmäßig ' +
    'abfragen; die Fehlerliste liefert exo_notion_import_entries mit status FAILED.',
  inputSchema: z.object({ importId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/notion-imports/${input.importId}`,
      responseSchema: notionImportResponseSchema,
    });
    return { text: describeImport(result.import), data: result };
  },
});

export const notionImportEntriesTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_entries',
  description:
    'Die Vorschau eines Notion-Imports als Baum, eine Ebene pro Aufruf (ohne parentId die ' +
    'oberste, mit parentId die Einträge darunter), mit Größe und Anzahl je Teilbaum. Mit ' +
    'status (z. B. FAILED) stattdessen alle Einträge in diesem Zustand: die Fehlerliste.',
  inputSchema: z.object({
    importId: idSchema,
    parentId: idSchema.optional(),
    status: notionImportEntryStatusSchema.optional(),
    limit: z.number().int().min(1).max(500).default(100),
    offset: z.number().int().min(0).default(0),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/notion-imports/${input.importId}/entries`,
      query: {
        parentId: input.parentId,
        status: input.status,
        limit: input.limit,
        offset: input.offset,
      },
      responseSchema: notionImportEntriesResponseSchema,
    });
    if (result.entries.length === 0) return { text: 'Keine Einträge.', data: result };
    const more =
      input.offset + result.entries.length < result.total
        ? `\n… ${result.total - input.offset - result.entries.length} weitere (offset erhöhen)`
        : '';
    return { text: `${result.entries.map(describeEntry).join('\n')}${more}`, data: result };
  },
});

export const notionImportStartTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_start',
  description:
    'Startet einen Notion-Import, dessen Vorschau bereit ist (READY). Ohne excludeEntryIds ' +
    'kommt alles mit; jede genannte Eintrags-id lässt diesen Eintrag samt allem darunter weg. ' +
    'Die Seiten entstehen unter einer neuen Seite „Notion-Import <Datum>“ (rootTitle ändert ' +
    'den Namen). Eine Datenbank wird eine Datenbank mit erkannten Spaltentypen (Zahl, Datum, ' +
    'Auswahl, Mehrfachauswahl, Checkbox, URL, sonst Text), jede Zeile eine Seite mit ihrem Text; ' +
    'eine Verknüpfungsspalte wird eine echte Verknüpfung, wenn ihre Zieldatenbank mitkommt, ' +
    'sonst Text. Dateien werden Anhänge ihrer Seite (Bilder als Bild, sonst als Dateiblock an ' +
    'ihrer Stelle im Text) und laufen durch die Texterkennung; excludeFileExtensions und ' +
    'maxFileBytes lassen Dateien nach Typ (Endungen aus exo_notion_import_get) oder Größe weg. ' +
    'Verweise zwischen importierten Seiten zeigen danach auf die neuen Seiten, Verweise auf ' +
    'nicht Übernommenes bleiben Text mit dem Hinweis „nicht importiert“. ' +
    'Hat der Arbeitsbereich eine Speichergrenze und passen die ausgewählten Dateien nicht ' +
    'mehr hinein, wird der Start mit storage_limit_reached abgelehnt (die Antwort nennt Grenze, ' +
    'Belegung und Bedarf); dann weniger Dateien wählen oder Platz schaffen. ' +
    'Läuft im Hintergrund; Fortschritt mit exo_notion_import_get.',
  inputSchema: z.object({
    importId: idSchema,
    excludeEntryIds: z.array(idSchema).max(NOTION_IMPORT_MAX_EXCLUDED).optional(),
    rootTitle: z.string().trim().min(1).max(200).optional(),
    excludeFileExtensions: z
      .array(notionImportFileExtensionSchema)
      .max(200)
      .optional()
      .describe(
        'Dateiendungen ohne Punkt, die wegbleiben, etwa ["mp4"]; "" für Dateien ohne Endung',
      ),
    maxFileBytes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Dateien über dieser Größe in Bytes bleiben weg'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `notion-import:${input.importId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/notion-imports/${input.importId}/start`,
      body: {
        excludeEntryIds: input.excludeEntryIds,
        rootTitle: input.rootTitle,
        excludeFileExtensions: input.excludeFileExtensions,
        maxFileBytes: input.maxFileBytes,
      },
      responseSchema: notionImportResponseSchema,
    });
    return { text: describeImport(result.import), data: result };
  },
});

export const notionImportCancelTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_cancel',
  description:
    'Bricht einen Notion-Import ab. Ein laufender hält vor der nächsten Seite an; was schon ' +
    'übernommen ist, bleibt. Mit exo_notion_import_retry geht er später weiter.',
  inputSchema: z.object({ importId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `notion-import:${input.importId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/notion-imports/${input.importId}/cancel`,
      responseSchema: notionImportResponseSchema,
    });
    return { text: describeImport(result.import), data: result };
  },
});

export const notionImportRetryTool: AnyToolDefinition = defineTool({
  name: 'exo_notion_import_retry',
  description:
    'Lässt einen beendeten, abgebrochenen oder fehlgeschlagenen Notion-Import weiterlaufen: ' +
    'fehlgeschlagene Einträge werden erneut versucht, offene erledigt, schon übernommene ' +
    'Seiten bleiben, wie sie sind, auch nach einem Absturz des Workers mitten in einer Seite. ' +
    'Einer, der schon beim Lesen des Archivs scheiterte, liest es neu.',
  inputSchema: z.object({ importId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `notion-import:${input.importId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/notion-imports/${input.importId}/retry`,
      responseSchema: notionImportResponseSchema,
    });
    return { text: describeImport(result.import), data: result };
  },
});

export const NOTION_IMPORT_TOOLS: readonly AnyToolDefinition[] = [
  notionImportCreateTool,
  notionImportListTool,
  notionImportGetTool,
  notionImportEntriesTool,
  notionImportStartTool,
  notionImportCancelTool,
  notionImportRetryTool,
];
