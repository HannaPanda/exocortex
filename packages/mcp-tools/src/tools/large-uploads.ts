import { z } from 'zod';

import {
  createLargeUploadRequestSchema,
  createLargeUploadResponseSchema,
  idSchema,
  type LargeUpload,
  largeUploadListResponseSchema,
  largeUploadResponseSchema,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';

import { groupDigits } from '../format.js';
import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Large uploads straight into the storage (issue #272).
 *
 * The way for a file above the ordinary upload's 25 MB, up to the limit the
 * deployment sets (10 GB by default). The agent starts the upload with a
 * tool, its script cuts the file into parts and PUTs each to an address it
 * fetches from `partsUrl`, and a tool finishes it. The bytes pass neither
 * through the model nor through the API.
 *
 * Starting and finishing are MCP only: the built-in AI holds no files, so on
 * its surface the tools would hand out addresses nobody could use
 * (`SURFACE_EXEMPT`). Reading, listing and cancelling are on both, because a
 * person's own upload from the browser is as much the assistant's business
 * as any other thing the person did.
 */

const MIB = 1_024 * 1_024;

function describeSize(bytes: number): string {
  return bytes >= 1_024 * MIB
    ? `${(bytes / (1_024 * MIB)).toFixed(2)} GiB`
    : `${(bytes / MIB).toFixed(1)} MiB`;
}

function describeUpload(upload: LargeUpload): string {
  const head = `Upload ${upload.id} (${upload.filename}, ${describeSize(upload.byteSize)}, ${groupDigits(upload.partCount)} Teile)`;
  switch (upload.state) {
    case 'open':
      return `${head} ist offen bis ${upload.expiresAt}.`;
    case 'completed':
      return (
        `${head} ist fertig: Anhang ${upload.attachmentId ?? ''}.` +
        (upload.embedUrl === null || upload.propertyId !== null
          ? ''
          : ` Einbetten mit: ![Beschreibung](${upload.embedUrl})`)
      );
    case 'aborted':
      return `${head} ist beendet ohne Datei (${upload.failureCode ?? 'unbekannt'}).`;
  }
}

/**
 * The script the start answers with. One temporary file per part, because a
 * part sent from a pipe would go out chunked and the storage needs its
 * length; `dd` reads exactly that part and nothing else of the file.
 */
function partScript(input: { partsUrl: string; partSize: number; partCount: number }): string {
  return [
    'F=/pfad/zur/datei',
    `P='${input.partsUrl}'`,
    `S=${String(input.partSize)}; N=${String(input.partCount)}; T=$(mktemp)`,
    'for i in $(seq 1 $N); do',
    '  dd if="$F" of="$T" bs=$S skip=$((i-1)) count=1 status=none &&',
    '  U=$(curl -fsS "$P$i") &&',
    '  curl -fsS -o /dev/null -X PUT -T "$T" "$U" || { echo "Teil $i fehlgeschlagen"; break; }',
    'done; rm -f "$T"',
  ].join('\n');
}

export const attachmentLargeUploadStartTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_large_upload_start',
  description:
    'Der Weg für eine große lokale Datei (über 25 MB, bis zur Grenze der Installation, ' +
    'üblicherweise 10 GB), etwa ein Video oder ein großes PDF: startet einen Upload in Teilen ' +
    'direkt in den Speicher. byteSize ist die genaue Größe der Datei in Bytes (stat -c %s). ' +
    'Die Antwort nennt partsUrl, Teilgröße und Teilzahl und ein Shell-Skript: es schneidet die ' +
    'Datei, holt für jeden Teil mit GET partsUrl<Teilnummer> eine Adresse und schickt den Teil ' +
    'mit PUT dorthin. Danach exo_attachment_large_upload_complete aufrufen. Ein abgebrochenes ' +
    'Skript kann fehlende Teile nachreichen (exo_attachment_large_upload_get nennt die ' +
    'vorhandenen). partsUrl ist ein Geheimnis: nirgends hinschreiben. Für kleine Dateien ' +
    'reicht exo_attachment_upload_ticket. documentId ist Pflicht; mit propertyId landet die ' +
    'Datei in der Dateien-Zelle der Zeile documentId.',
  inputSchema: z.object({ workspaceId: idSchema }).extend(createLargeUploadRequestSchema.shape),
  surfaces: ['mcp'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `workspace:${input.workspaceId}`,
  async execute(client, input) {
    const { workspaceId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${workspaceId}/large-uploads`,
      body,
      responseSchema: createLargeUploadResponseSchema,
    });
    const { upload } = result;
    const text =
      `${describeUpload(upload)}\n` +
      `Teilgröße ${String(upload.partSize)} Bytes, ${String(upload.partCount)} Teile. ` +
      'Skript (Dateipfad in F eintragen):\n' +
      partScript({
        partsUrl: result.partsUrl,
        partSize: upload.partSize,
        partCount: upload.partCount,
      }) +
      '\nDanach: exo_attachment_large_upload_complete mit uploadId ' +
      `${upload.id}. Abbrechen: exo_attachment_large_upload_abort.`;
    return { text, data: result };
  },
});

export const attachmentLargeUploadGetTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_large_upload_get',
  description:
    'Sagt, wo ein großer Upload steht: offen (mit den Teilen, die schon im Speicher liegen, ' +
    'damit ein abgebrochenes Skript nur die fehlenden nachreicht), fertig (mit embedUrl) oder ' +
    'beendet ohne Datei (mit Grund). Nur eigene Uploads.',
  inputSchema: z.object({ uploadId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/large-uploads/${input.uploadId}`,
      responseSchema: largeUploadResponseSchema,
    });
    const { upload } = result;
    let text = describeUpload(upload);
    if (upload.state === 'open') {
      const have = new Set(result.uploadedParts.map((part) => part.partNumber));
      const missing: number[] = [];
      for (let number = 1; number <= upload.partCount; number += 1) {
        if (!have.has(number)) missing.push(number);
      }
      text +=
        ` ${String(have.size)} von ${String(upload.partCount)} Teilen da ` +
        `(${describeSize(result.uploadedBytes)}).` +
        (missing.length === 0
          ? ' Alle Teile da: exo_attachment_large_upload_complete aufrufen.'
          : ` Es fehlen: ${missing.slice(0, 40).join(', ')}${missing.length > 40 ? ' …' : ''}.`);
    }
    return { text, data: result };
  },
});

export const attachmentLargeUploadListTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_large_upload_list',
  description:
    'Die eigenen großen Uploads eines Arbeitsbereichs aus den letzten sieben Tagen, neueste ' +
    'zuerst: offene, fertige und abgebrochene, auch die aus dem Browser.',
  inputSchema: z.object({ workspaceId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/workspaces/${input.workspaceId}/large-uploads`,
      responseSchema: largeUploadListResponseSchema,
    });
    const text =
      result.uploads.length === 0
        ? 'Keine großen Uploads in den letzten sieben Tagen.'
        : result.uploads.map(describeUpload).join('\n');
    return { text, data: result };
  },
});

export const attachmentLargeUploadCompleteTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_large_upload_complete',
  description:
    'Schließt einen großen Upload ab, wenn alle Teile im Speicher liegen: die Teile werden zur ' +
    'Datei zusammengesetzt, ihr Typ aus dem Inhalt gelesen und sie erscheint als Anhang der ' +
    'Seite. Fehlen Teile, sagt die Antwort welche. Antwortet mit embedUrl zum Einbetten.',
  inputSchema: z.object({ uploadId: idSchema }),
  surfaces: ['mcp'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `large-upload:${input.uploadId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/large-uploads/${input.uploadId}/complete`,
      responseSchema: uploadAttachmentResponseSchema,
    });
    const text =
      `Datei hochgeladen: ${result.attachment.filename} (id: ${result.attachment.id}).\n` +
      `Einbetten mit: ![Beschreibung](${result.embedUrl})`;
    return { text, data: result };
  },
});

export const attachmentLargeUploadAbortTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_large_upload_abort',
  description:
    'Bricht einen offenen großen Upload ab und löscht die Teile, die schon im Speicher liegen. ' +
    'Ein Upload, den niemand abschließt, wird nach einem Tag ohne neue Teile ohnehin aufgeräumt.',
  inputSchema: z.object({ uploadId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  // The parts already sent are gone and have to be sent again.
  destructive: true,
  target: (input) => `large-upload:${input.uploadId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/large-uploads/${input.uploadId}`,
      responseSchema: largeUploadResponseSchema,
    });
    return { text: describeUpload(result.upload), data: result };
  },
});

export const LARGE_UPLOAD_TOOLS: readonly AnyToolDefinition[] = [
  attachmentLargeUploadStartTool,
  attachmentLargeUploadGetTool,
  attachmentLargeUploadListTool,
  attachmentLargeUploadCompleteTool,
  attachmentLargeUploadAbortTool,
];
