-- Reading answers out (issue #436, ADR-143). Written by hand, like every
-- migration here.
--
-- * `elevenlabs` is a provider, `speech` the one purpose it serves. No
--   existing connection is released for it.
-- * The deployment may hold a stored, encrypted key: the credential check
--   already takes a secret without an environment variable in every scope, so
--   only the two lists change.
-- * `ai_run.kind` gains SPEECH and `ai_run.characters`, how much was read out.
-- * `speech_profile` holds one person's consent and choices.

ALTER TYPE "AiRunKind" ADD VALUE 'SPEECH';

ALTER TABLE "ai_run" ADD COLUMN "characters" INTEGER;

ALTER TABLE "ai_provider_connection" DROP CONSTRAINT "ai_provider_connection_provider_check";
ALTER TABLE "ai_provider_connection" ADD CONSTRAINT "ai_provider_connection_provider_check"
  CHECK ("provider" IN ('openrouter', 'cline', 'synthetic', 'elevenlabs'));

ALTER TABLE "ai_provider_connection" DROP CONSTRAINT "ai_provider_connection_purposes_check";
ALTER TABLE "ai_provider_connection" ADD CONSTRAINT "ai_provider_connection_purposes_check" CHECK (
  "purposes" IS NOT NULL
  AND "purposes" <@ ARRAY[
    'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
    'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
    'extraction', 'transcription', 'speech'
  ]::TEXT[]
);

-- ElevenLabs speaks and nothing else does.
ALTER TABLE "ai_provider_connection" ADD CONSTRAINT "ai_provider_connection_speech_check" CHECK (
  ("provider" = 'elevenlabs' AND "purposes" <@ ARRAY['speech']::TEXT[])
  OR ("provider" <> 'elevenlabs' AND NOT ('speech' = ANY ("purposes")))
);

CREATE TYPE "SpeechTelegram" AS ENUM ('OFF', 'ON_VOICE', 'ALWAYS');

CREATE TABLE "speech_profile" (
  "userId"          TEXT NOT NULL,
  "consentProvider" TEXT,
  "consentModel"    TEXT,
  "consentAccount"  "AiConnectionScope",
  "consentAt"       TIMESTAMP(3),
  "voiceId"         TEXT,
  "voiceName"       TEXT,
  "telegram"        "SpeechTelegram" NOT NULL DEFAULT 'ON_VOICE',
  "updatedAt"       TIMESTAMP(3) NOT NULL,

  CONSTRAINT "speech_profile_pkey" PRIMARY KEY ("userId"),
  -- A consent is whole or absent.
  CONSTRAINT "speech_profile_consent_check" CHECK (
    num_nonnulls("consentProvider", "consentModel", "consentAccount", "consentAt") IN (0, 4)
  ),
  CONSTRAINT "speech_profile_account_check" CHECK (
    "consentAccount" IS NULL OR "consentAccount" IN ('USER', 'SYSTEM')
  )
);

ALTER TABLE "speech_profile" ADD CONSTRAINT "speech_profile_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
