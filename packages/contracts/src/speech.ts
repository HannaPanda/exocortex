import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';
import { type Settings } from './settings';

/**
 * Reading an answer out (issue #436, ADR-143): in the browser's chat, for the
 * app, and as a voice message on Telegram.
 *
 * Three things have to hold before a word is sent: the deployment allows it
 * (`ai.speechAllowed`), a key may pay (the person's own ElevenLabs
 * connection, or the server's key an admin stored for everybody), and the
 * person consented to the provider, the model and whose account the text goes
 * to. The sound passes through and is stored nowhere here.
 */

/** The longest text one request reads out, after Markdown is taken off. */
export const SPEECH_PART_MAX_CHARS = 2_500;
/** The first piece of a run's answer, short so that listening starts soon. */
export const SPEECH_FIRST_PART_CHARS = 400;
/** The most of one answer a Telegram voice message reads out; the text stands above it whole. */
export const SPEECH_TELEGRAM_MAX_CHARS = 5_000;
/** What a client may hand in as `text`, Markdown included. */
export const SPEECH_TEXT_MAX_CHARS = 5_000;

/** Which piece of a run's answer the audio is, counted from 0, and how many there are. */
export const SPEECH_PART_HEADER = 'x-speech-part';
export const SPEECH_PARTS_HEADER = 'x-speech-parts';

export const SPEECH_PROVIDER = 'elevenlabs';

/** A stock voice every ElevenLabs account has, used until somebody chooses one. */
export const SPEECH_DEFAULT_VOICE = { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George' } as const;

export const speechVoiceIdSchema = z.string().regex(/^[A-Za-z0-9]{8,64}$/u);

/**
 * Why nothing is read out: `disabled` (the deployment), `unavailable` (no key
 * may pay), `consent_required`, `provider_not_allowed` (the person's or the
 * workspace's list of providers), `connection_refused` (switched off or
 * ambiguous).
 */
export const SPEECH_BLOCKS = [
  'disabled',
  'unavailable',
  /** The server's key may not pay here, and the person has none (issue #418). */
  'own_key_required',
  'provider_not_allowed',
  'connection_refused',
  'consent_required',
] as const;
export const speechBlockSchema = z.enum(SPEECH_BLOCKS);
export type SpeechBlock = z.infer<typeof speechBlockSchema>;

/**
 * What a person consents to. `account` is whose ElevenLabs account the text
 * goes to: its owner can read it there, so the server's account is a consent
 * of its own.
 */
export const speechTermsSchema = z.object({
  provider: z.string(),
  model: z.string(),
  account: z.enum(['USER', 'SYSTEM']),
});
export type SpeechTerms = z.infer<typeof speechTermsSchema>;

export const speechConsentSchema = speechTermsSchema.extend({ grantedAt: isoDateTimeSchema });
export type SpeechConsent = z.infer<typeof speechConsentSchema>;

/** Exactly what was agreed to: another model or another account is asked about again. */
export function speechConsentCovers(consent: SpeechTerms | null, terms: SpeechTerms): boolean {
  return (
    consent !== null &&
    consent.provider === terms.provider &&
    consent.model === terms.model &&
    consent.account === terms.account
  );
}

export function speechModelOf(settings: Pick<Settings, 'ai.speechModel'>): string {
  return settings['ai.speechModel'];
}

/** When an answer over Telegram is also a voice message. */
export const speechTelegramSchema = z.enum(['off', 'on_voice', 'always']);
export type SpeechTelegram = z.infer<typeof speechTelegramSchema>;

export const speechVoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The language the voice was made for, when the provider names one (`de`). */
  language: z.string().nullable(),
});
export type SpeechVoice = z.infer<typeof speechVoiceSchema>;

export const speechStatusSchema = z.object({
  allowed: z.boolean(),
  /** Null while no key may pay: there is nothing to consent to yet. */
  terms: speechTermsSchema.nullable(),
  consent: speechConsentSchema.nullable(),
  consentCurrent: z.boolean(),
  blockedBy: speechBlockSchema.nullable(),
  /** The chosen voice; null for the default one. */
  voice: z.object({ id: z.string(), name: z.string() }).nullable(),
  defaultVoice: z.object({ id: z.string(), name: z.string() }),
  telegram: speechTelegramSchema,
  limits: z.object({ textMaxChars: z.number().int(), partMaxChars: z.number().int() }),
});
export type SpeechStatus = z.infer<typeof speechStatusSchema>;

export const speechStatusQuerySchema = z.object({ workspaceId: idSchema.optional() });

export const speechVoicesResponseSchema = z.object({ voices: z.array(speechVoiceSchema) });
export type SpeechVoicesResponse = z.infer<typeof speechVoicesResponseSchema>;

export const updateSpeechRequestSchema = z
  .object({
    /** A voice of the paying account, or null for the default one. */
    voiceId: speechVoiceIdSchema.nullable().optional(),
    telegram: speechTelegramSchema.optional(),
  })
  .refine((request) => request.voiceId !== undefined || request.telegram !== undefined, {
    message: 'Name at least one of voiceId and telegram',
  });
export type UpdateSpeechRequest = z.infer<typeof updateSpeechRequestSchema>;

/** Exactly one of a finished run's answer and a text. */
export const speechRequestSchema = z.union([
  z.strictObject({
    /** A finished run the caller may read; its answer is read out. */
    runId: idSchema,
    /** Which piece of it, counted from 0; `x-speech-parts` says how many there are. */
    part: z.number().int().min(0).max(1_000).default(0),
    voiceId: speechVoiceIdSchema.optional(),
  }),
  z.strictObject({
    /** The workspace the text belongs to: its list of allowed providers applies. */
    workspaceId: idSchema,
    text: z.string().trim().min(1).max(SPEECH_TEXT_MAX_CHARS),
    voiceId: speechVoiceIdSchema.optional(),
  }),
]);
export type SpeechRequest = z.infer<typeof speechRequestSchema>;

/** The server's key, as an admin sees it: that there is one, never what it is. */
export const speechServerKeySchema = z.object({
  configured: z.boolean(),
  hint: z.string(),
  updatedAt: isoDateTimeSchema.nullable(),
  lastUsedAt: isoDateTimeSchema.nullable(),
  /** Whether this deployment can store a key at all. */
  available: z.boolean(),
});
export type SpeechServerKey = z.infer<typeof speechServerKeySchema>;

export const setSpeechServerKeyRequestSchema = z.object({
  secret: z.string().trim().min(8).max(4096),
});
export type SetSpeechServerKeyRequest = z.infer<typeof setSpeechServerKeyRequestSchema>;
