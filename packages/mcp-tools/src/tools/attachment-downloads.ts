import { z } from 'zod';

import {
  attachmentDownloadUrlResponseSchema,
  createDownloadTicketResponseSchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/*
 * The two ways a file leaves eXocortex for an agent's disk without passing
 * through its model: a one-time ticket the API serves (issue #204), and a
 * signed storage address that answers byte ranges (issue #272, ADR-126).
 */

/**
 * Download tickets (issue #204): the way out for a file that should land on
 * the agent's disk rather than in its context -- a PDF to run a tool over, an
 * archive, the full-size original of a picture.
 *
 * MCP only, for the reason the upload ticket is: the built-in AI has no disk
 * and no shell, so an address it could never fetch is not an offer.
 */
export const attachmentDownloadTicketTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_download_ticket',
  description:
    'Der Weg, eine Datei aus eXocortex auf deine Platte zu holen, ohne dass ihre Bytes durch ' +
    'dein Modell gehen: gibt eine einmalige Download-Adresse zurück, zehn Minuten gültig, die ' +
    'dein Skript oder deine Shell abruft, zum Beispiel mit curl -sS -o datei.pdf <downloadUrl>. ' +
    'Für jede Art Anhang (PDF, ZIP, SVG, Office, Medien, das Original eines Bilds). Ein Bild ' +
    'ansehen geht direkter mit exo_attachment_read_image. Die Adresse ist ein Geheimnis für genau ' +
    'einen Abruf: nicht in Seiten, Commits oder Nachrichten schreiben, und nie als Bildadresse ' +
    'in eine Seite einbetten (dafür gilt /api/attachments/<id>/download).',
  inputSchema: z.object({ attachmentId: idSchema }),
  surfaces: ['mcp'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/attachments/${input.attachmentId}/download-tickets`,
      responseSchema: createDownloadTicketResponseSchema,
    });
    const { ticket } = result;
    const text =
      `Download-Ticket für ${ticket.filename} (${ticket.mimeType}, ${ticket.byteSize} Bytes), ` +
      `gültig bis ${ticket.expiresAt}, für genau einen Abruf.\n` +
      `curl -sS -o '${shellSafeFilename(ticket.filename)}' '${result.downloadUrl}'\n` +
      'Die Adresse ist ein Geheimnis: nirgends hinschreiben. Ein zweiter Abruf braucht ein neues Ticket.';
    return { text, data: result };
  },
});

/**
 * A signed address straight to the storage (issue #272, ADR-126): the way to
 * a large file, a video an agent wants to probe with ffprobe, or a resumable
 * download, because the storage answers `Range` itself and the bytes never
 * pass through eXocortex. Several requests may use it within its five
 * minutes, unlike a download ticket.
 *
 * MCP only, for the ticket's reason: the built-in AI has no disk and no HTTP
 * client, and an address in its answer would be kept in the conversation.
 */
export const attachmentDownloadUrlTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_download_url',
  description:
    'Eine signierte Adresse direkt in den Speicher für einen Anhang, fünf Minuten gültig: für große ' +
    'Dateien wie Videos, zum Fortsetzen eines abgebrochenen Downloads (curl -C -) oder um nur einen ' +
    'Teil zu lesen (Range-Anfragen, zum Beispiel ffprobe auf ein Video). Die Bytes gehen nicht durch ' +
    'eXocortex und nicht durch dein Modell. Ausgestellt wird nur, wenn du die Datei lesen darfst, ' +
    'mit derselben Prüfung wie beim Download; eine entzogene Freigabe bekommt keine neue Adresse. ' +
    'Innerhalb der fünf Minuten sind mehrere Abrufe möglich, danach eine neue Adresse holen. ' +
    'Die Adresse ist ein Geheimnis: nicht in Seiten, Commits oder Nachrichten schreiben und nie in ' +
    'eine Seite einbetten (dafür gilt /api/attachments/<id>/download). Für eine kleine Datei auf ' +
    'die Platte reicht auch exo_attachment_download_ticket.',
  inputSchema: z.object({ attachmentId: idSchema }),
  surfaces: ['mcp'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/attachments/${input.attachmentId}/download-url`,
      responseSchema: attachmentDownloadUrlResponseSchema,
    });
    const text =
      `Direkte Adresse für ${result.filename} (${result.mimeType}, ${result.byteSize} Bytes), ` +
      `gültig bis ${result.expiresAt}; der Speicher beantwortet Range-Anfragen.\n` +
      `curl -sS -C - -o '${shellSafeFilename(result.filename)}' '${result.url}'\n` +
      'Die Adresse ist ein Geheimnis: nirgends hinschreiben. Nach Ablauf eine neue holen.';
    return { text, data: result };
  },
});

/**
 * A filename for the `-o` of the curl line: a person named the file, so a
 * quote or a slash in it must not break out of the quoted argument or write
 * somewhere else. Only the name changes, never the download.
 */
function shellSafeFilename(filename: string): string {
  const safe = filename.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[.-]+/, '');
  return safe.length === 0 ? 'download' : safe;
}
