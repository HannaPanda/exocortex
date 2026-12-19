-- Voice messages (issue #211, ADR-136). Written by hand, like every migration
-- here.
--
-- * `transcription` is a new purpose of the connection resolver. The check
--   constraint on `ai_provider_connection.purposes` names it, and the
--   connections that exist are released for it the way new ones are: a
--   person's and a workspace's (`USER_CONNECTION_PURPOSES`,
--   `WORKSPACE_CONNECTION_PURPOSES`) and the deployment's OpenRouter
--   connection. Whether one of them is asked at all is decided per call by
--   `ai.transcriptionAllowed`, `ai.transcriptionEnabled` and the person's
--   consent; releasing them changes nothing until a voice message arrives.
-- * `ai_run.kind` gains TRANSCRIPTION, so the usage report counts them.
-- * `transcription_consent` holds one consent per person, `transcription`
--   one receipt per voice message (never the audio past the call, never the
--   text), and `channel_inbound_update.fileDuration` the length Telegram
--   declared, checked before anything is fetched.

-- AlterEnum
ALTER TYPE "AiRunKind" ADD VALUE 'TRANSCRIPTION';

-- The purposes list (`INFERENCE_PURPOSES`).
ALTER TABLE "ai_provider_connection" DROP CONSTRAINT "ai_provider_connection_purposes_check";
ALTER TABLE "ai_provider_connection" ADD CONSTRAINT "ai_provider_connection_purposes_check" CHECK (
  "purposes" IS NOT NULL
  AND "purposes" <@ ARRAY[
    'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
    'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
    'extraction', 'transcription'
  ]::TEXT[]
);

UPDATE "ai_provider_connection"
SET "purposes" = ARRAY(
  SELECT DISTINCT unnest("purposes" || ARRAY['transcription'])
  ORDER BY 1
)
WHERE "scope" IN ('USER', 'WORKSPACE')
   OR ("scope" = 'SYSTEM' AND "provider" = 'openrouter');

-- AlterTable
ALTER TABLE "channel_inbound_update" ADD COLUMN     "fileDuration" INTEGER;

-- CreateEnum
CREATE TYPE "TranscriptionSource" AS ENUM ('BROWSER', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "TranscriptionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "transcription_consent" (
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "noRetention" BOOLEAN NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transcription_consent_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "transcription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "source" "TranscriptionSource" NOT NULL,
    "status" "TranscriptionStatus" NOT NULL DEFAULT 'PENDING',
    "format" TEXT,
    "byteSize" INTEGER NOT NULL,
    "durationSeconds" DOUBLE PRECISION,
    "storageKey" TEXT,
    "errorCode" TEXT,
    "aiRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "transcription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "transcription_userId_createdAt_idx" ON "transcription"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "transcription_createdAt_idx" ON "transcription"("createdAt");

-- AddForeignKey
ALTER TABLE "transcription_consent" ADD CONSTRAINT "transcription_consent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transcription" ADD CONSTRAINT "transcription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transcription" ADD CONSTRAINT "transcription_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
