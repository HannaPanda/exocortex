import { z } from 'zod';

import { AUDIO_FORMATS } from './audio';
import { idSchema, isoDateTimeSchema } from './primitives';
import { mergeProviderRouting, type ProviderRouting } from './provider-routing';
import { type Settings } from './settings';

/**
 * Voice messages (issue #211, ADR-136): speech turned into text, in the
 * browser's chat and over Telegram.
 *
 * The audio is a means and never a record. It goes to one speech-to-text
 * model, the text that comes back is the person's own message (in the
 * browser after they read and corrected it, on Telegram as it is), and the
 * audio is deleted. What stays is a `transcription` row naming how long,
 * what for, how it ended and the `ai_run` that paid, never the audio and
 * never the text.
 *
 * Three things have to hold before any audio is fetched or sent:
 * the deployment allows voice messages (`ai.transcriptionAllowed`), a
 * connection may pay for them (the person's own, or, where the workspace
 * switched it on, the workspace's and the deployment's), and the person
 * consented to exactly the provider, model and retention the deployment
 * names now.
 */

/** The longest voice message taken, in seconds. Longer ones are refused before they are sent. */
export const TRANSCRIPTION_MAX_SECONDS = 600;
/** The largest voice message taken. Telegram's Bot API hands a bot nothing larger either. */
export const TRANSCRIPTION_MAX_BYTES = 20 * 1024 * 1024;
/** How long the browser's request waits for the text: the model has two minutes, the rest is queue. */
export const TRANSCRIPTION_WAIT_MS = 150_000;
/** How long an audio object may outlive its transcription before the minute sweep deletes it. */
export const TRANSCRIPTION_AUDIO_GRACE_MS = 10 * 60 * 1000;
/** How long the rows (ids, length, outcome, never content) are kept. */
export const TRANSCRIPTION_RECORD_DAYS = 30;

export const transcriptionSourceSchema = z.enum(['browser', 'telegram']);
export type TranscriptionSource = z.infer<typeof transcriptionSourceSchema>;

export const transcriptionStatusSchema = z.enum(['pending', 'completed', 'failed']);
export type TranscriptionStatus = z.infer<typeof transcriptionStatusSchema>;

/**
 * Why a voice message became no text, as a code every reader words for
 * itself:
 *
 * - `disabled`: the deployment does not take voice messages (or its AI is off);
 * - `unavailable`: no connection may pay here: the workspace did not switch
 *   voice messages on and the person has no connection of their own;
 * - `consent_required`: the person never consented, or consented to another
 *   provider, model or retention than the one in force;
 * - `too_long`, `too_large`: over `TRANSCRIPTION_MAX_SECONDS` or `_BYTES`;
 * - `unsupported_format`: the bytes are no audio container this takes;
 * - `empty`: the model heard no words;
 * - `connection_refused`, `key_unreadable`: the connection that should pay
 *   cannot (switched off, not released, a key that does not decrypt);
 * - `own_key_required`: only the deployment's key could have paid, and it may
 *   not (issue #418);
 * - `provider_failed`, `timed_out`: the provider answered with an error or
 *   not in time;
 * - `download_failed`: Telegram did not hand the file over;
 * - `abandoned`: the request went away before the worker reached it, and the
 *   sweep deleted the audio.
 */
export const TRANSCRIPTION_ERROR_CODES = [
  'disabled',
  'unavailable',
  'consent_required',
  'too_long',
  'too_large',
  'unsupported_format',
  'empty',
  'connection_refused',
  'key_unreadable',
  'own_key_required',
  'provider_failed',
  'timed_out',
  'download_failed',
  'abandoned',
] as const;
export const transcriptionErrorCodeSchema = z.enum(TRANSCRIPTION_ERROR_CODES);
export type TranscriptionErrorCode = z.infer<typeof transcriptionErrorCodeSchema>;

/**
 * What a person consents to: where the audio goes. A consent holds only
 * while all three are what the deployment names now; a new model, another
 * provider or a routing that no longer promises no retention asks again.
 */
export const transcriptionTermsSchema = z.object({
  /** The connection provider the audio is sent to (`openrouter`). */
  provider: z.string().min(1).max(40),
  /** The speech-to-text model, an OpenRouter slug. */
  model: z.string().min(1).max(120),
  /**
   * Whether the routing in force keeps the audio away from providers that
   * store or train on it (`data_collection: "deny"` and `zdr: true`).
   */
  noRetention: z.boolean(),
});
export type TranscriptionTerms = z.infer<typeof transcriptionTermsSchema>;

/** Only OpenRouter serves speech to text today; a local Whisper would be a provider of its own. */
export const TRANSCRIPTION_PROVIDER = 'openrouter';

/**
 * The provider preferences a voice message is sent with: the deployment's
 * `ai.providerRouting` with `ai.transcriptionProviderRouting` laid over it
 * key by key (ADR-063). Configuration, never code: the default of the
 * second setting is what keeps the audio away from retention.
 */
export function transcriptionRouting(
  settings: Pick<Settings, 'ai.providerRouting' | 'ai.transcriptionProviderRouting'>,
): ProviderRouting {
  return mergeProviderRouting(
    settings['ai.providerRouting'],
    settings['ai.transcriptionProviderRouting'],
  );
}

/** Whether a routing object promises that no provider keeps or trains on the audio. */
export function routingPromisesNoRetention(routing: ProviderRouting): boolean {
  return routing.data_collection === 'deny' && (routing as Record<string, unknown>)['zdr'] === true;
}

/** The terms a consent has to name today, read from the settings in force. */
export function transcriptionTermsOf(
  settings: Pick<
    Settings,
    'ai.providerRouting' | 'ai.transcriptionProviderRouting' | 'ai.transcriptionModel'
  >,
): TranscriptionTerms {
  return {
    provider: TRANSCRIPTION_PROVIDER,
    model: settings['ai.transcriptionModel'],
    noRetention: routingPromisesNoRetention(transcriptionRouting(settings)),
  };
}

/** Whether a stored consent still covers the terms in force: all three, exactly. */
export function consentCovers(
  consent: TranscriptionTerms | null | undefined,
  terms: TranscriptionTerms,
): boolean {
  return (
    consent !== null &&
    consent !== undefined &&
    consent.provider === terms.provider &&
    consent.model === terms.model &&
    consent.noRetention === terms.noRetention
  );
}

export const transcriptionConsentSchema = transcriptionTermsSchema.extend({
  grantedAt: isoDateTimeSchema,
});
export type TranscriptionConsent = z.infer<typeof transcriptionConsentSchema>;

/** Consenting names the terms the person read, so a change in between is refused, never covered. */
export const grantTranscriptionConsentRequestSchema = transcriptionTermsSchema;
export type GrantTranscriptionConsentRequest = z.infer<
  typeof grantTranscriptionConsentRequestSchema
>;

/** One voice message as it is kept: facts, never the audio, never the text. */
export const transcriptionRecordSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  source: transcriptionSourceSchema,
  status: transcriptionStatusSchema,
  errorCode: transcriptionErrorCodeSchema.nullable(),
  format: z.enum(AUDIO_FORMATS).nullable(),
  byteSize: z.number().int().nonnegative(),
  /** Measured from the container where it says, otherwise as declared; null when neither. */
  durationSeconds: z.number().nonnegative().nullable(),
  /** Whether the audio is still stored; false once it was deleted, which is the normal end. */
  audioStored: z.boolean(),
  /** The `ai_run` of kind TRANSCRIPTION that paid, once there was a call. */
  aiRunId: idSchema.nullable(),
  createdAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
});
export type TranscriptionRecord = z.infer<typeof transcriptionRecordSchema>;

/**
 * Who would pay for a voice message in one workspace, or why nobody may:
 * the scope the resolver chose, or its refusal code.
 */
export const transcriptionPayerSchema = z.object({
  scope: z.enum(['USER', 'WORKSPACE', 'SYSTEM']).nullable(),
  refusal: z.string().nullable(),
});
export type TranscriptionPayer = z.infer<typeof transcriptionPayerSchema>;

/** `GET /api/me/transcription`: everything a person or an agent needs to know about voice messages. */
export const transcriptionStatusResponseSchema = z.object({
  /** The deployment takes voice messages at all (`ai.transcriptionAllowed` and `ai.enabled`). */
  allowed: z.boolean(),
  /** The terms in force: where the audio would go now. */
  terms: transcriptionTermsSchema,
  /** The person's consent, as given; null when there is none. */
  consent: transcriptionConsentSchema.nullable(),
  /** Whether that consent covers `terms`. */
  consentCurrent: z.boolean(),
  /** The workspace asked about, when one was named. */
  workspace: z
    .object({
      id: idSchema,
      /** The workspace switched voice messages on for its own and the deployment's connection. */
      enabled: z.boolean(),
      payer: transcriptionPayerSchema,
      /** Everything holds: a voice message sent now would be transcribed. */
      ready: z.boolean(),
      /** The first reason it would not, when it would not. */
      blockedBy: transcriptionErrorCodeSchema.nullable(),
    })
    .nullable(),
  limits: z.object({
    maxSeconds: z.number().int().positive(),
    maxBytes: z.number().int().positive(),
  }),
  /** The person's most recent voice messages, newest first. */
  recent: z.array(transcriptionRecordSchema),
});
export type TranscriptionStatusResponse = z.infer<typeof transcriptionStatusResponseSchema>;

export const transcriptionStatusQuerySchema = z.object({
  workspaceId: idSchema.optional(),
});

/** `POST /api/ai/transcriptions`: the text, or why there is none, and the record either way. */
export const transcribeResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('ready'),
    /** The person's own words; they read and send them, nothing stores them here. */
    text: z.string(),
    transcription: transcriptionRecordSchema,
  }),
  z.object({
    outcome: z.literal('failed'),
    error: z.object({ code: transcriptionErrorCodeSchema }),
    transcription: transcriptionRecordSchema,
  }),
]);
export type TranscribeResponse = z.infer<typeof transcribeResponseSchema>;

/** What the worker hands back to the request waiting for it. */
export const transcriptionResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('ready'), text: z.string() }),
  z.object({ outcome: z.literal('failed'), code: transcriptionErrorCodeSchema }),
]);
export type TranscriptionResult = z.infer<typeof transcriptionResultSchema>;

/**
 * The length a voice message is held to: what its container says, otherwise
 * what the browser or Telegram declared. Null when neither knows, which only
 * the size limit then bounds.
 */
export function effectiveAudioSeconds(
  measured: number | null,
  declared: number | null | undefined,
): number | null {
  if (measured !== null) return measured;
  return declared === null || declared === undefined || declared <= 0 ? null : declared;
}

/** Whether a voice message is over a limit, and which. */
export function transcriptionLimitRefusal(input: {
  byteSize: number;
  seconds: number | null;
}): 'too_large' | 'too_long' | null {
  if (input.byteSize > TRANSCRIPTION_MAX_BYTES) return 'too_large';
  if (input.seconds !== null && input.seconds > TRANSCRIPTION_MAX_SECONDS) return 'too_long';
  return null;
}
