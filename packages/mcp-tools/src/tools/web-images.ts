import { z } from 'zod';

import {
  blockIdSchema,
  documentContentWriteResponseSchema,
  documentGranularWriteResponseSchema,
  idSchema,
  isoDateTimeSchema,
  type UploadAttachmentResponse,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';

import { describeApiError, ExocortexApiError } from '../client.js';
import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Pictures from the web onto a page in one call (issue #212, decision of
 * 2026-12-09).
 *
 * `exo_attachment_upload_url` fetches one address and is fenced as web
 * content (ADR-030), so under the default `guarded` policy a run of the
 * built-in AI that used it could write nothing afterwards: not the embed of
 * the picture it just fetched, not a second picture. The decision was not to
 * move the fence but to need no second step: this tool fetches every address
 * and writes the embeds at the named place within the one call the policy
 * already allowed. It is fenced exactly like the single import, so after it
 * the run is locked as before.
 *
 * It composes three existing routes (the URL import, the block write, the
 * page write) instead of adding one, because each of them already carries
 * its own checks: the address check per hop, the page's permission, the
 * growth limit (ADR-057) and the delivery to an open editor (ADR-016). The
 * fetches run side by side so six slow hosts still fit the built-in AI's
 * per-call time limit; the page is written once, so the pictures arrive as
 * one change with one snapshot.
 */

/** Six fetches of at most fifteen seconds each, side by side, fit a minute. */
export const WEB_IMAGES_MAX = 6;

const webImageSchema = z.object({
  url: z.string().url().max(2048).describe('Öffentliche Adresse des Bildes (http oder https).'),
  alt: z
    .string()
    .max(300)
    .optional()
    .describe('Beschreibung des Bildes für die Seite. Ohne sie steht der Dateiname da.'),
  filename: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Eigener Dateiname für den Anhang. Die Endung bleibt die der Datei.'),
});

const webImagesInputSchema = z
  .object({
    workspaceId: idSchema,
    documentId: idSchema.describe(
      'Die Seite, auf der die Bilder erscheinen. Die Dateien werden ihre Anhänge.',
    ),
    images: z.array(webImageSchema).min(1).max(WEB_IMAGES_MAX),
    blockId: blockIdSchema
      .optional()
      .describe(
        'Der Block, an dem die Bilder landen. Ohne ihn gehen sie ans Ende der Seite ' +
          '(mode "append") oder an ihren Anfang (mode "prepend").',
      ),
    mode: z
      .enum(['append', 'prepend', 'replace'])
      .default('append')
      .describe(
        '"append" setzt die Bilder hinter den Block, "prepend" davor, "replace" ersetzt den ' +
          'Block durch sie (etwa einen Link auf ein fremdes Bild). "replace" braucht blockId.',
      ),
    expectedYjsUpdatedAt: isoDateTimeSchema.optional(),
  })
  .refine((input) => input.mode !== 'replace' || input.blockId !== undefined, {
    message: 'mode "replace" braucht blockId: ohne Block gibt es nichts zu ersetzen.',
  });

/** The words inside `![…]`, which may not open or close the brackets. */
function altText(image: { alt?: string | undefined }, filename: string): string {
  const clean = (text: string) => text.replace(/[[\]\s]+/gu, ' ').trim();
  const given = clean(image.alt ?? '');
  if (given.length > 0) return given;
  return clean(filename.replace(/\.[^.]+$/u, '')) || 'Bild';
}

/** One line per file: a picture as a picture, anything else as a link to it. */
function embedLine(image: { alt?: string | undefined }, result: UploadAttachmentResponse): string {
  const label = altText(image, result.attachment.filename);
  return result.attachment.mimeType.startsWith('image/')
    ? `![${label}](${result.embedUrl})`
    : `[${label}](${result.embedUrl})`;
}

function failureText(error: unknown): string {
  if (error instanceof ExocortexApiError) return describeApiError(error);
  return error instanceof Error ? error.message : String(error);
}

export const attachmentEmbedUrlsTool: AnyToolDefinition = defineTool({
  name: 'exo_attachment_embed_urls',
  description:
    `Holt bis zu ${WEB_IMAGES_MAX} Bilder von öffentlichen Adressen als Anhänge einer Seite und ` +
    'bettet sie im selben Aufruf an der genannten Stelle ein, in der angegebenen Reihenfolge. ' +
    'Das ist der Weg, wenn eine Seite Bilder aus dem Netz zeigen soll: ein Aufruf statt Hochladen ' +
    'und Schreiben einzeln. Mit blockId und mode "append", "prepend" oder "replace" landen sie ' +
    'hinter, vor oder anstelle dieses Blocks; ohne blockId am Ende (oder mit "prepend" am Anfang) ' +
    'der Seite. Für jedes Bild alt mitgeben, die Beschreibung, die auf der Seite steht. ' +
    'Geprüft wird wie bei exo_attachment_upload_url: nur öffentlich erreichbare Adressen, jede ' +
    'Weiterleitung neu geprüft, der Inhalt entscheidet über den Dateityp. Eine Datei, die kein ' +
    'Bild ist, wird als Link eingefügt. Eine Adresse, die nicht geholt werden kann, wird in der ' +
    'Antwort genannt; die anderen werden trotzdem eingebettet. Die Bilder kommen aus dem offenen ' +
    'Netz: danach behandelt die eingebaute KI den Lauf wie nach jeder Web-Recherche. Blockkennungen ' +
    'kommen aus exo_page_block_read oder exo_page_read mit includeBlockIds: true.',
  inputSchema: webImagesInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'attachments',
  mutating: true,
  // Fetched from the open web, like the single import (ADR-030). The fence is
  // unchanged: the pictures are written inside the call the policy allowed,
  // and every write after it in the same run is judged as before.
  untrustedOutput: 'web',
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { workspaceId, documentId, images, blockId, mode, expectedYjsUpdatedAt } = input;
    const settled = await Promise.allSettled(
      images.map((image) =>
        client.request({
          method: 'POST',
          path: `/api/workspaces/${workspaceId}/attachments/from-url`,
          body: { url: image.url, documentId, filename: image.filename ?? null, propertyId: null },
          responseSchema: uploadAttachmentResponseSchema,
        }),
      ),
    );

    const lines: string[] = [];
    const fetched: UploadAttachmentResponse[] = [];
    const failed: string[] = [];
    settled.forEach((outcome, index) => {
      const image = images[index];
      if (image === undefined) return;
      if (outcome.status === 'fulfilled') {
        fetched.push(outcome.value);
        lines.push(embedLine(image, outcome.value));
      } else {
        failed.push(`${image.url}: ${failureText(outcome.reason)}`);
      }
    });
    if (fetched.length === 0) {
      throw new Error(`Kein Bild geholt, die Seite ist unverändert. ${failed.join('; ')}`);
    }

    const markdown = lines.join('\n\n');
    const write = async () => {
      if (blockId === undefined) {
        const result = await client.request({
          method: 'POST',
          path: `/api/documents/${documentId}/content`,
          body: { markdown, mode, expectedYjsUpdatedAt },
          responseSchema: documentContentWriteResponseSchema,
        });
        return { ...result, blockIds: [] as string[] };
      }
      return client.request({
        method: 'POST',
        path: `/api/documents/${documentId}/content/block`,
        body: { blockId, markdown, mode, expectedYjsUpdatedAt },
        responseSchema: documentGranularWriteResponseSchema,
      });
    };

    let written: Awaited<ReturnType<typeof write>>;
    try {
      written = await write();
    } catch (error) {
      // The files are attachments of the page by now. Say so, with the lines
      // that would embed them, so a caller that may still write does not
      // fetch them a second time.
      const note =
        `Die Bilder sind schon Anhänge der Seite, aber nicht eingebettet: ${lines.join(' ')}` +
        (failed.length > 0 ? ` Nicht geholt: ${failed.join('; ')}` : '');
      if (error instanceof ExocortexApiError) {
        throw new ExocortexApiError(
          error.code,
          `${error.message}. ${note}`,
          error.status,
          error.correlationId,
          error.details,
        );
      }
      throw new Error(`${failureText(error)}. ${note}`, { cause: error });
    }

    const where =
      blockId === undefined
        ? mode === 'prepend'
          ? 'am Anfang der Seite'
          : 'am Ende der Seite'
        : mode === 'replace'
          ? `anstelle von Block ${blockId}`
          : `${mode === 'prepend' ? 'vor' : 'hinter'} Block ${blockId}`;
    const files = fetched
      .map((result) => `${result.attachment.filename} (${result.attachment.mimeType})`)
      .join(', ');
    const blocks =
      written.blockIds.length > 0 ? ` Neue Blöcke: ${written.blockIds.join(', ')}.` : '';
    const live = written.appliedToLiveSession
      ? ' Die Seite war geöffnet; die Bilder sind dort sofort sichtbar.'
      : '';
    const missing = failed.length > 0 ? ` Nicht geholt: ${failed.join('; ')}` : '';
    const warnings =
      written.warnings.length > 0 ? ` Warnungen: ${written.warnings.join('; ')}` : '';
    return {
      text:
        `${fetched.length} von ${images.length} ${images.length === 1 ? 'Bild' : 'Bildern'} ` +
        `${where} auf Seite ${documentId} eingebettet: ${files}. Snapshot ` +
        `${written.snapshotId} zum Zurückrollen.${blocks}${live}${missing}${warnings}`,
      data: {
        attachments: fetched.map((result) => ({
          attachmentId: result.attachment.id,
          filename: result.attachment.filename,
          mimeType: result.attachment.mimeType,
          byteSize: result.attachment.byteSize,
          embedUrl: result.embedUrl,
        })),
        failed,
        write: written,
      },
    };
  },
});
