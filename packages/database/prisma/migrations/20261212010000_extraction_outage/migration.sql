-- The admins hear when the PDF text engine stops answering (issue #384, ADR-110).
--
-- `EXTRACTION` is a push occasion of its own, switchable per device like every
-- other (ADR-052). Unlike `AI_RUN`, the devices of the deployment's admins do
-- gain it here: the admins asked for exactly this message (the decision in
-- issue #384), and a notification about an outage that has to be switched on
-- first would be found out about during the outage. Nobody else's device
-- gains it, and nobody else is ever sent it.
--
-- `extraction_outage` is one row per outage, so an outage is one message and
-- its end another, and a restarted worker does not announce it twice.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TYPE "NotificationKind" ADD VALUE 'EXTRACTION';

CREATE TABLE "extraction_outage" (
    "id" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "announcedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "givenUp" INTEGER NOT NULL DEFAULT 0,
    "givenUpAnnounced" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "extraction_outage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "extraction_outage_endedAt_idx" ON "extraction_outage"("endedAt");
