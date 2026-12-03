import { z } from 'zod';

import { documentCoverErrorDetailSchema } from './events';
import { idSchema } from './primitives';

/**
 * A picture drawn by an image model outside a page cover (issue #350,
 * ADR-106): in a chat, for the person who asked, or onto a page.
 *
 * The picture is an ordinary attachment. In a chat it belongs to the
 * conversation (ADR-095) and is marked with the run that drew it, so the chat
 * shows it under that run's answer and the sweep for unsent files leaves it
 * alone; on a page it is a file of that page like any upload. Every picture
 * asked of a model is one `ai_run` of kind IMAGE, paid for by the cover's rule
 * (ADR-090, ADR-091).
 */

/** Longest description a person or a model may hand the image model. */
export const IMAGE_PROMPT_MAX_CHARS = 2_000;

export const generateImageRequestSchema = z.object({
  /** What to draw, in the asker's own words. Passed through, never rewritten. */
  prompt: z.string().trim().min(1).max(IMAGE_PROMPT_MAX_CHARS),
  /**
   * The page the picture becomes a file of. Without one, the picture goes
   * into the conversation of the AI run asking, which only a run has.
   */
  documentId: idSchema.nullable().default(null),
  /**
   * A picture the caller can read that the model changes instead of drawing
   * from nothing (issue #350): a picture attached in the chat, one a run drew,
   * or one on a page. Its pixels go to the image model with the words.
   */
  sourceAttachmentId: idSchema.nullable().default(null),
});
export type GenerateImageRequest = z.input<typeof generateImageRequestSchema>;

/**
 * Why no picture came back, as a code every reader words for itself. The
 * cover's codes (who refused which key, a model that drew nothing), plus a
 * request that ran out of time.
 */
export const imageGenerationErrorSchema = z.union([
  documentCoverErrorDetailSchema,
  z.object({ code: z.literal('timed_out') }),
  /** The image model refused a picture to change: it draws, but cannot edit. */
  z.object({ code: z.literal('edit_unsupported'), model: z.string() }),
  /** The picture to change could not be read as the person who asked. */
  z.object({ code: z.literal('source_unreadable') }),
]);
export type ImageGenerationError = z.infer<typeof imageGenerationErrorSchema>;

/** What the worker hands back to the request waiting for it. */
export const imageGenerationResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('ready'), attachmentId: idSchema, model: z.string() }),
  z.object({ outcome: z.literal('failed'), error: imageGenerationErrorSchema }),
]);
export type ImageGenerationResult = z.infer<typeof imageGenerationResultSchema>;

export const generatedImageSchema = z.object({
  id: idSchema,
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().nonnegative(),
  /** The page it is a file of, or null for a chat picture. */
  documentId: idSchema.nullable(),
  /** The conversation it belongs to, or null for a page's file. */
  conversationId: idSchema.nullable(),
  /** `attachmentDownloadPath`: the address that belongs in a page's Markdown. */
  embedUrl: z.string(),
  /** The image model that drew it. */
  model: z.string(),
});
export type GeneratedImageAttachment = z.infer<typeof generatedImageSchema>;

export const generateImageResponseSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('ready'), image: generatedImageSchema }),
  z.object({ outcome: z.literal('failed'), error: imageGenerationErrorSchema }),
]);
export type GenerateImageResponse = z.infer<typeof generateImageResponseSchema>;

/** Copies a file the caller can read onto a page they can change. */
export const copyAttachmentRequestSchema = z.object({
  documentId: idSchema,
});
export type CopyAttachmentRequest = z.infer<typeof copyAttachmentRequestSchema>;
