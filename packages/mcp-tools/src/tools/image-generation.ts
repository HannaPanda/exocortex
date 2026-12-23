import { z } from 'zod';

import {
  generateImageResponseSchema,
  idSchema,
  IMAGE_PROMPT_MAX_CHARS,
  type ImageGenerationError,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Pictures drawn on request (issue #350, ADR-106), and the copy that puts a
 * chat picture onto a page.
 *
 * `exo_image_generate` sits in `core`: asking the chat for a picture is a
 * first-order thing to ask a chat, like a question or a checklist, and a
 * domain of its own would be a reworded router (ADR-089) for one tool.
 */

/** How long the tool waits for the picture; the API itself gives up a little earlier. */
const IMAGE_TOOL_TIMEOUT_MS = 160_000;

/** Why no picture came back, in a sentence a model can act on. */
export function imageErrorText(error: ImageGenerationError): string {
  switch (error.code) {
    case 'unavailable':
      return 'Bilder erzeugen ist hier nicht eingerichtet oder ausgeschaltet. Sag das der Person; es gibt keinen anderen Weg.';
    case 'no_picture':
      return `Das Bildmodell ${error.model} hat kein Bild geliefert; es kann wahrscheinlich keine Bilder erzeugen. Nicht wiederholen.`;
    case 'key_refused':
      return error.reason === 'credits'
        ? `Der ${error.ownKey ? 'eigene Schlüssel des Arbeitsbereichs' : 'Schlüssel der Installation'} hat kein Guthaben mehr. Nicht wiederholen.`
        : `Der ${error.ownKey ? 'eigene Schlüssel des Arbeitsbereichs' : 'Schlüssel der Installation'} wurde abgelehnt. Nicht wiederholen.`;
    case 'own_key_required':
      return 'Der Schlüssel der Installation darf hier nicht zahlen, und es gibt keinen eigenen. Die Person legt unter Einstellungen, KI-Anbieter eine eigene Verbindung an, oder der Besitzer trägt in den Arbeitsbereich-Einstellungen unter „KI“ einen Schlüssel ein. Nicht wiederholen.';
    case 'key_unreadable':
      return 'Der eigene Schlüssel des Arbeitsbereichs lässt sich nicht lesen und muss neu eingetragen werden. Nicht wiederholen.';
    case 'timed_out':
      return 'Das Bild kam nicht rechtzeitig. Die Person kann es noch einmal versuchen lassen; jeder Versuch kostet.';
    case 'failed':
      return 'Das Bild konnte nicht erzeugt werden. Nicht von selbst wiederholen, jeder Versuch kostet.';
    case 'edit_unsupported':
      return `Das Bildmodell ${error.model} kann malen, aber kein vorhandenes Bild bearbeiten. Sag der Person, dass Bearbeiten hier nicht geht; ein neues Bild nach Beschreibung geht weiterhin.`;
    case 'source_unreadable':
      return 'Das Bild, das geändert werden soll, ließ sich nicht lesen. Prüf die Kennung (sourceAttachmentId).';
  }
}

export const imageGenerateTool: AnyToolDefinition = defineTool({
  name: 'exo_image_generate',
  description:
    'Lässt ein Bildmodell ein Bild nach einer Beschreibung malen oder ein vorhandenes Bild ' +
    'bearbeiten, und wartet darauf (bis zu zwei Minuten). Jedes Bild kostet Geld und zählt wie ' +
    'ein Titelbild in der Nutzung; frag nicht mehrmals nach demselben Bild. prompt: was zu sehen ' +
    'sein soll, möglichst konkret (Motiv, Stil, Format), in der Sprache der Person; beim ' +
    'Bearbeiten, was sich ändern soll („entferne den Fleck links auf der Wange“). ' +
    'sourceAttachmentId: das Bild, das geändert werden soll, etwa eines, das die Person im Chat ' +
    'angehängt hat (seine Kennung steht bei den Bildern zur Nachricht), eines, das du vorher ' +
    'erzeugt hast (Kennung aus der Antwort dieses Werkzeugs), oder ein Bild einer Seite. Ohne ' +
    'documentId landet das Bild im Chat, unter deiner Antwort: von dort kann die Person es ' +
    'ansehen, herunterladen und in eine Seite übernehmen; verlinke es dann nicht zusätzlich. Das ' +
    'geht nur in einem Chat. Mit documentId wird es eine Datei dieser Seite (Bearbeitungsrecht ' +
    'nötig) und die Antwort nennt die Adresse zum Einbetten mit exo_page_write; ein Bild, das ' +
    'schon im Chat liegt, kommt mit exo_attachment_copy auf eine Seite. Das Original bleibt ' +
    'immer, wie es ist.',
  inputSchema: z.object({
    prompt: z.string().trim().min(1).max(IMAGE_PROMPT_MAX_CHARS),
    documentId: idSchema
      .optional()
      .describe('Die Seite, zu der das Bild gehören soll. Weglassen für ein Bild im Chat.'),
    sourceAttachmentId: idSchema
      .optional()
      .describe('Das Bild, das bearbeitet werden soll. Weglassen für ein neues Bild.'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'core',
  mutating: true,
  target: (input) =>
    input.documentId === undefined ? 'conversation' : `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/ai/images',
      body: {
        prompt: input.prompt,
        documentId: input.documentId ?? null,
        sourceAttachmentId: input.sourceAttachmentId ?? null,
      },
      responseSchema: generateImageResponseSchema,
      timeoutMs: IMAGE_TOOL_TIMEOUT_MS,
    });
    if (result.outcome === 'failed') {
      return { text: `Kein Bild: ${imageErrorText(result.error)}`, data: result, isError: true };
    }
    const { image } = result;
    const text =
      image.conversationId !== null
        ? `Bild erzeugt (id: ${image.id}, Modell ${image.model}). Es steht im Chat unter deiner ` +
          'Antwort; die Person kann es dort ansehen, herunterladen und in eine Seite übernehmen. ' +
          'Beschreib kurz, was du malen lassen hast, ohne es als Bild zu verlinken.'
        : `Bild erzeugt und als Datei der Seite ${image.documentId ?? ''} abgelegt ` +
          `(id: ${image.id}, Modell ${image.model}).\nEinbetten mit: ![Beschreibung](${image.embedUrl})`;
    return { text, data: result };
  },
});

export const attachmentCopyTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_copy',
  description:
    'Kopiert eine Datei, die du lesen darfst, als neue Datei auf eine Seite, die du bearbeiten ' +
    'darfst. So kommt ein Bild aus einem Chat (etwa eines, das exo_image_generate dort gemalt ' +
    'hat) auf eine Seite: das Original bleibt, wo es ist. Die Antwort nennt die Adresse zum ' +
    'Einbetten: ![Beschreibung](embedUrl) über exo_page_write.',
  inputSchema: z.object({ attachmentId: idSchema, documentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/attachments/${input.attachmentId}/copy`,
      body: { documentId: input.documentId },
      responseSchema: uploadAttachmentResponseSchema,
    });
    return {
      text:
        `Datei kopiert: ${result.attachment.filename} (id: ${result.attachment.id}) auf Seite ` +
        `${input.documentId}.\nEinbetten mit: ![Beschreibung](${result.embedUrl})`,
      data: result,
    };
  },
});

export const IMAGE_GENERATION_TOOLS: readonly AnyToolDefinition[] = [
  imageGenerateTool,
  attachmentCopyTool,
];
