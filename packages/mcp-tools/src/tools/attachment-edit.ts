import {
  changesImage,
  editImageFieldsSchema,
  editImageResponseSchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Crop, turn and mirror a picture (issue #311): the editor's image editor on
 * the agent surfaces. The answer is a new attachment on the same page and the
 * original stays; swapping the picture on the page is an ordinary page write,
 * the same second step the browser takes as one undoable edit.
 */
export const attachmentEditImageTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_edit_image',
  description:
    'Schneidet ein Bild auf einer Seite zu, dreht es um 90, 180 oder 270 Grad im Uhrzeigersinn ' +
    'oder spiegelt es (PNG, JPEG, WebP, AVIF). Die Reihenfolge ist fest: erst drehen, dann ' +
    'spiegeln, dann zuschneiden; crop nennt den Ausschnitt als Anteile (0 bis 1) des gedrehten ' +
    'Bilds, so wie du es mit exo_attachment_read_image siehst. Das Ergebnis ist ein neuer Anhang ' +
    'auf derselben Seite, das Original bleibt unverändert. Damit die Seite das neue Bild zeigt, ' +
    'ersetze danach die Bildadresse /api/attachments/<alte attachmentId>/download im Bildblock ' +
    'durch embedUrl (exo_page_block_update oder exo_page_patch); Größe, Rahmen und ' +
    'Bildunterschrift in den geschweiften Klammern dahinter bleiben stehen.',
  inputSchema: editImageFieldsSchema.extend({ attachmentId: idSchema }).refine(changesImage, {
    message: 'Nichts zu ändern: nenne eine Drehung, eine Spiegelung oder einen Ausschnitt.',
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `attachment:${input.attachmentId}`,
  async execute(client, input) {
    const { attachmentId, ...edit } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/attachments/${attachmentId}/edit`,
      body: edit,
      responseSchema: editImageResponseSchema,
    });
    const text =
      `Neues Bild ${result.attachment.filename} (${result.width} × ${result.height} Pixel, ` +
      `${result.attachment.mimeType}) als Anhang ${result.attachment.id}; das Original ` +
      `${result.sourceAttachmentId} ist unverändert.\n` +
      `Bildadresse für die Seite: ${result.embedUrl}\n` +
      'Die Seite zeigt noch das alte Bild, bis du die Adresse im Bildblock ersetzt.';
    return { text, data: result };
  },
});
