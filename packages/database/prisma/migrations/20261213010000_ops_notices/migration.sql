-- Operational notices for the admins (issue #385, ADR-111).
--
-- Four push occasions of their own, each switchable per device (ADR-052),
-- sent to the deployment's admins only. `ops_event` counts what used to be a
-- log line only; `ops_notice` keeps what the admins were told. `ai_model`
-- remembers a model nobody serves any more until it answers again.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TYPE "NotificationKind" ADD VALUE 'SUBSCRIPTION_FALLBACK';
ALTER TYPE "NotificationKind" ADD VALUE 'MODEL_NOT_COVERED';
ALTER TYPE "NotificationKind" ADD VALUE 'MODEL_UNAVAILABLE';
ALTER TYPE "NotificationKind" ADD VALUE 'MEMORY_JOB';

CREATE TYPE "OpsEventKind" AS ENUM ('SUBSCRIPTION_FALLBACK', 'MODEL_NOT_COVERED', 'MODEL_UNAVAILABLE', 'MEMORY_JOB_FAILED');

CREATE TABLE "ops_event" (
    "id" TEXT NOT NULL,
    "kind" "OpsEventKind" NOT NULL,
    "model" TEXT,
    "costMicroUsd" INTEGER,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_event_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ops_event_kind_occurredAt_idx" ON "ops_event"("kind", "occurredAt");

CREATE TABLE "ops_notice" (
    "id" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "message" TEXT NOT NULL,
    "model" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "costMicroUsd" INTEGER,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_notice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ops_notice_sentAt_idx" ON "ops_notice"("sentAt");
CREATE INDEX "ops_notice_kind_model_sentAt_idx" ON "ops_notice"("kind", "model", "sentAt");

ALTER TABLE "ai_model" ADD COLUMN "unavailableSince" TIMESTAMP(3);
ALTER TABLE "ai_model" ADD COLUMN "unavailableNotifiedAt" TIMESTAMP(3);
