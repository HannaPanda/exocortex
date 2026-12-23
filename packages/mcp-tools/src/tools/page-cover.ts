import { z } from 'zod';

import {
  coverPositionSchema,
  type DocumentCoverContext,
  documentCoverFromUrlRequestSchema,
  documentCoverPresetSchema,
  documentSummarySchema,
  generateDocumentCoverResponseSchema,
  idSchema,
  type PageIconSuggestionFailure,
  pageIconSuggestionResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

import { formatDocumentSummary } from './page-render.js';

/**
 * Drawing a page cover (ADR-090), split from `pages.ts` when the page context
 * of issue #224 made it a tool with a sentence of its own to say.
 */

const pageGenerateCoverInputSchema = z
  .object({
    documentId: idSchema,
    /** What to draw, in the user's own words. Any language. */
    prompt: z.string().trim().max(1_000).optional(),
    /** The same choice as "Kontext aus der Seite" in the browser (issue #224). */
    pageContext: z.boolean().optional(),
  })
  .refine((value) => value.pageContext === true || (value.prompt ?? '').length >= 3, {
    message: 'Entweder "prompt" (mindestens drei Zeichen) oder "pageContext": true angeben.',
    path: ['prompt'],
  });

/** What of the page went to the image model, in one sentence (issue #224). */
function coverContextLine(context: DocumentCoverContext | null): string {
  if (context === null) return '';
  const parts = ['der Titel'];
  if (context.topics.length > 0) parts.push(`die Hauptthemen ${context.topics.join(', ')}`);
  if (context.source === 'summary') parts.push('ihre Zusammenfassung');
  if (context.source === 'opening') parts.push('ihr Anfang');
  const last = parts.pop() as string;
  const list = parts.length === 0 ? last : `${parts.join(', ')} und ${last}`;
  return ` Aus der Seite gingen mit: ${list}.`;
}

export const pageGenerateCoverTool: AnyToolDefinition = defineTool({
  name: 'exo_page_generate_cover',
  description:
    'Lässt die KI ein Titelbild für eine Seite malen und setzt es. Das Bild entsteht im ' +
    'Hintergrund und ist nicht sofort fertig: der Aufruf bestätigt nur den Auftrag. ' +
    'Braucht ein eingerichtetes Bildmodell, sonst antwortet die API mit ai_image_unavailable. ' +
    'Es zahlt der Arbeitsbereich der Seite; auf einer nur geteilten Seite dein eigener (im Chat ' +
    'der des Chats, sonst dein erster; ohne einen: ai_image_no_own_workspace). Geteilt reicht ' +
    'eine Freigabe zum Bearbeiten, auch für die Seite allein. Mit pageContext: true geht ' +
    'zusätzlich gekürzt mit, worum es auf der Seite geht (Titel, Überschriften als ' +
    'Hauptthemen, Zusammenfassung oder Anfang; nie Code und nie Anhänge); dann darf prompt ' +
    'fehlen. Die Antwort nennt, was davon an das Bildmodell ging.',
  inputSchema: pageGenerateCoverInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'appearance',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${input.documentId}/cover/generate`,
      body: { prompt: input.prompt ?? '', pageContext: input.pageContext ?? false },
      responseSchema: generateDocumentCoverResponseSchema,
    });
    return {
      text:
        `Titelbild wird erzeugt für Seite ${result.documentId}. Es erscheint, sobald es fertig ist.` +
        coverContextLine(result.pageContext),
      data: result,
    };
  },
});

/**
 * A cover picture from an address (issue #335), the browser's "Link" in the
 * cover menu. A tool of its own rather than a `url` on `exo_page_set_cover`
 * for the reason `exo_attachment_upload_url` is one: `untrustedOutput` is
 * declared per tool, and fencing every cover change because one of them
 * fetches from the web would end a run for choosing a colour.
 */
export const pageCoverFromUrlTool: AnyToolDefinition = defineTool({
  name: 'exo_page_cover_from_url',
  description:
    'Setzt ein Bild aus dem Netz als Titelbild einer Seite: eXocortex holt die Adresse selbst ' +
    '(öffentlich erreichbar, kein localhost, keine internen Netze; Weiterleitungen werden neu ' +
    'geprüft), behält die Datei nur, wenn sie ein Bild ist, und setzt sie mit dem Ausschnitt ' +
    'in der Mitte. Ein vorhandenes Titelbild (auch eines aus der Galerie) wird ersetzt.',
  inputSchema: z.object({ documentId: idSchema }).extend(documentCoverFromUrlRequestSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'appearance',
  mutating: true,
  // The picture comes from outside this deployment, exactly as with
  // `exo_attachment_upload_url` (ADR-030).
  untrustedOutput: 'web',
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${input.documentId}/cover/from-url`,
      body: { url: input.url },
      responseSchema: documentSummarySchema,
    });
    return {
      text: `Titelbild aus dem Netz gesetzt: ${formatDocumentSummary(result)}`,
      data: result,
    };
  },
});

const pageSetCoverInputSchema = z
  .object({
    documentId: idSchema,
    /**
     * An image attachment of the same workspace — upload one with
     * `exo_attachment_upload` first — or `null` to remove the cover.
     */
    attachmentId: idSchema
      .nullable()
      .optional()
      .describe(
        'Bild-Anhang desselben Arbeitsbereichs als Titelbild, oder null, um das Titelbild ' +
          '(auch ein Galerie-Titelbild) zu entfernen.',
      ),
    /** A cover from the gallery instead of a picture (issue #335). */
    preset: documentCoverPresetSchema
      .optional()
      .describe(
        'Titelbild aus der Galerie statt eines Bildes: ruhige Farben (gray, brown, green, blue, ' +
          'purple) und Verläufe (sunrise, lagoon, dusk). Ersetzt ein vorhandenes Bild.',
      ),
    position: coverPositionSchema.optional(),
  })
  .refine((input) => (input.attachmentId === undefined) !== (input.preset === undefined), {
    message: 'Genau eines von attachmentId und preset angeben.',
  });

export const pageSetCoverTool: AnyToolDefinition = defineTool({
  name: 'exo_page_set_cover',
  description:
    'Setzt das Titelbild einer Seite oder entfernt es (attachmentId null). Drei Wege: ein ' +
    'Bild-Anhang desselben Workspace (hochzuladen mit exo_attachment_upload_ticket oder ' +
    'exo_attachment_upload und dieser Seite als documentId) oder preset, ein Titelbild aus ' +
    'der Galerie ohne Datei. Ein Bild aus dem Netz setzt exo_page_cover_from_url, ein neues ' +
    'zeichnen lässt exo_page_generate_cover. ' +
    'position ist der senkrechte Bildausschnitt in Prozent: 0 zeigt die Oberkante, 100 die ' +
    'Unterkante, 50 die Mitte; für ein Galerie-Titelbild bedeutungslos.',
  inputSchema: pageSetCoverInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'appearance',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const preset = input.preset;
    const attachmentId = input.attachmentId ?? null;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/documents/${input.documentId}`,
      body:
        preset !== undefined
          ? // A gallery cover replaces a picture; the API clears it.
            { coverPreset: preset }
          : {
              coverAttachmentId: attachmentId,
              // Removing the cover leaves the crop alone: it means nothing
              // without an image, and the next one starts in the middle anyway.
              ...(attachmentId === null || input.position === undefined
                ? {}
                : { coverPosition: input.position }),
            },
      responseSchema: documentSummarySchema,
    });
    const text =
      preset !== undefined
        ? `Titelbild aus der Galerie (${preset}) gesetzt: ${formatDocumentSummary(result)}`
        : attachmentId === null
          ? `Titelbild entfernt: ${formatDocumentSummary(result)}`
          : `Titelbild gesetzt: ${formatDocumentSummary(result)}`;
    return { text, data: result };
  },
});

const ICON_SUGGESTION_FAILURE: Record<PageIconSuggestionFailure, string> = {
  nothing_to_suggest:
    'Die Seite hat weder Titel noch Text, aus dem sich ein Symbol ableiten ließe.',
  ai_unavailable: 'Die KI ist für den zahlenden Arbeitsbereich ausgeschaltet oder ohne Modell.',
  provider_failed: 'Das Modell hat nicht oder ohne brauchbares Symbol geantwortet.',
  own_key_required:
    'Der Schlüssel der Installation darf hier nicht zahlen, und es gibt keinen eigenen. Die Person legt unter Einstellungen, KI-Anbieter eine eigene Verbindung an, oder der Besitzer trägt in den Arbeitsbereich-Einstellungen unter „KI“ einen Schlüssel ein.',
  key_unreadable: 'Der eigene KI-Schlüssel des Arbeitsbereichs ist nicht lesbar.',
  timed_out: 'Der Vorschlag kam nicht rechtzeitig.',
};

export const pageIconSuggestTool: AnyToolDefinition = defineTool({
  name: 'exo_page_icon_suggest',
  description:
    'Schlägt passende Seitensymbole aus dem Inhalt einer Seite vor (Emoji oder ' +
    '"lucide:<name>"), wie der Knopf "Aus dem Inhalt vorschlagen" im Symbolwähler. Ein ' +
    'kleines Modell liest Titel, Überschriften und Zusammenfassung oder Anfang, nie Code ' +
    'und nie Anhänge; der Aufruf kostet wenig und zählt in der Nutzung wie andere KI-Aufrufe. ' +
    'Ändert nichts an der Seite: gesetzt wird ein Symbol mit exo_page_set_layout (icon). ' +
    'Braucht Bearbeitungsrecht an der Seite.',
  inputSchema: z.object({ documentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'appearance',
  mutating: false,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${input.documentId}/icon/suggestions`,
      responseSchema: pageIconSuggestionResponseSchema,
    });
    const { suggestion } = result;
    return {
      text:
        suggestion.outcome === 'suggested'
          ? `Vorschläge für Seite ${result.documentId}: ${suggestion.icons.join(' ')}`
          : `Kein Vorschlag für Seite ${result.documentId}: ${ICON_SUGGESTION_FAILURE[suggestion.reason]}`,
      data: result,
    };
  },
});
