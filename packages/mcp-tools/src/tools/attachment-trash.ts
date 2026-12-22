import { z } from 'zod';

import {
  deletedFilesResponseSchema,
  idSchema,
  type RestoredFilePlace,
  restoreFileResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/*
 * The trash for files (issue #413): in, look, back, and gone for good. The
 * first three are on both agent surfaces because each can be taken back; the
 * last stays with the surfaces that ask twice, like `exo_page_delete`.
 */

const RESTORED: Record<RestoredFilePlace, string> = {
  shown: 'Die Seite zeigt sie noch an ihrer alten Stelle.',
  cell: 'Sie steht wieder in ihrer Datenbankspalte.',
  cover: 'Sie ist wieder das Titelbild der Seite.',
  appended: 'Kein Block zeigte sie mehr, deshalb steht sie jetzt am Ende der Seite.',
  none: 'Keine Seite zeigt sie an.',
};

const attachmentDeleteTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_delete',
  description:
    'Legt eine Datei (Anhang, Bild, PDF, Video) in den Papierkorb. Sie ist danach nirgends mehr ' +
    'abrufbar, auch nicht auf anderen Seiten, die sie zeigen; exo_attachment_restore holt sie ' +
    'mitsamt ihrem Text zurück. Der Block auf der Seite bleibt stehen und zeigt eine fehlende ' +
    'Datei, bis du ihn entfernst (exo_page_patch). Im Papierkorb zählt die Datei weiter zum ' +
    'Speicherplatz. Dateien eines Chats haben keinen Papierkorb und sind sofort weg; ' +
    'die löscht nur die Person oder ihr eigener Zugang, nie ein Lauf der eingebauten KI.',
  inputSchema: z.object({ attachmentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  destructive: true,
  target: (input) => `attachment:${input.attachmentId}`,
  async execute(client, input) {
    await client.request({
      method: 'DELETE',
      path: `/api/attachments/${input.attachmentId}`,
      responseSchema: z.unknown(),
    });
    return {
      text: `Datei ${input.attachmentId} gelöscht. exo_attachment_trash zeigt den Papierkorb.`,
    };
  },
});

const attachmentTrashTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_trash',
  description:
    'Listet die gelöschten Dateien im Papierkorb eines Arbeitsbereichs, die neuesten zuerst: ' +
    'Name, Größe, Seite, wer sie wann gelöscht hat und wann sie endgültig verschwinden. ' +
    'documentId beschränkt die Liste auf eine Seite. Du siehst nur Dateien, die du auch ' +
    'löschen darfst. Gelöschte Seiten zeigt exo_page_trash.',
  inputSchema: z.object({ workspaceId: idSchema, documentId: idSchema.optional() }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/workspaces/${input.workspaceId}/trash/files`,
      query: { documentId: input.documentId },
      responseSchema: deletedFilesResponseSchema,
    });
    if (result.files.length === 0) {
      return { text: 'Im Papierkorb liegt keine Datei.', data: result };
    }
    const lines = result.files.map(
      (file) =>
        `- ${file.filename} (${file.mimeType}, ${file.byteSize} Bytes, id: ${file.id})` +
        (file.documentId === null
          ? ''
          : `, Seite „${file.documentTitle ?? ''}“ (id: ${file.documentId})`) +
        `, gelöscht ${file.deletedAt}` +
        (file.deletedBy === null ? '' : ` von ${file.deletedBy.name}`),
    );
    return {
      text: [
        `${result.files.length} Datei(en) im Papierkorb, zusammen ${result.totalBytes} Bytes:`,
        ...lines,
        ...(result.truncated ? ['… und weitere; frag mit documentId nach einer Seite.'] : []),
        result.retentionDays === 0
          ? 'Sie bleiben, bis jemand sie wiederherstellt oder endgültig löscht.'
          : `Jede verschwindet ${result.retentionDays} Tage nach dem Löschen endgültig.`,
      ].join('\n'),
      data: result,
    };
  },
});

const attachmentRestoreTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_restore',
  description:
    'Holt eine Datei aus dem Papierkorb zurück, mit ihrem Text und ihrer Adresse. Zeigt die ' +
    'Seite sie noch, erscheint sie dort wieder; stand sie in einer Datenbankspalte, kommt sie ' +
    'dorthin zurück; sonst wird sie ans Ende der Seite gehängt. Die Antwort nennt die Stelle.',
  inputSchema: z.object({ attachmentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `attachment:${input.attachmentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/attachments/${input.attachmentId}/restore`,
      responseSchema: restoreFileResponseSchema,
    });
    return {
      text: `${result.attachment.filename} ist wiederhergestellt. ${RESTORED[result.place]}`,
      data: result,
    };
  },
});

const attachmentPurgeTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_purge',
  description:
    'Löscht eine Datei aus dem Papierkorb endgültig, samt Vorschaubild und ausgelesenem Text. ' +
    'Nichts macht das rückgängig, auch kein Snapshot. Die Datei muss vorher im Papierkorb ' +
    'liegen (exo_attachment_delete). Der erste Aufruf führt nichts aus; erst der identisch ' +
    'wiederholte löscht.',
  inputSchema: z.object({ attachmentId: idSchema }),
  surfaces: ['mcp'],
  domain: 'attachments',
  mutating: true,
  destructive: true,
  irreversible: true,
  target: (input) => `attachment:${input.attachmentId}`,
  async execute(client, input) {
    await client.request({
      method: 'DELETE',
      path: `/api/attachments/${input.attachmentId}/permanently`,
      responseSchema: z.unknown(),
    });
    return { text: `Datei ${input.attachmentId} endgültig gelöscht.` };
  },
});

export const ATTACHMENT_TRASH_TOOLS: readonly AnyToolDefinition[] = [
  attachmentDeleteTool,
  attachmentTrashTool,
  attachmentRestoreTool,
  attachmentPurgeTool,
];
