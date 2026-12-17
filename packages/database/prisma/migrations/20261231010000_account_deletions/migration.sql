-- Account deletions (issue #150 stage 2, ADR-131): one row per deletion a
-- person or an admin asked for. No foreign key to "user": the row is the
-- receipt that outlives the account, with ids, dates and counts only.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "AccountDeletionOrigin" AS ENUM ('SELF', 'ADMIN');

CREATE TYPE "AccountDeletionStatus" AS ENUM ('SCHEDULED', 'RUNNING', 'BLOCKED', 'FAILED', 'DONE', 'CANCELLED');

CREATE TABLE "account_deletion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "origin" "AccountDeletionOrigin" NOT NULL,
    "requestedById" TEXT,
    "status" "AccountDeletionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "previousDisabledAt" TIMESTAMP(3),
    "completedSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorDetail" JSONB,
    "counts" JSONB,
    "correlationId" TEXT NOT NULL,

    CONSTRAINT "account_deletion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "account_deletion_status_scheduledFor_idx" ON "account_deletion"("status", "scheduledFor");

CREATE INDEX "account_deletion_userId_idx" ON "account_deletion"("userId");

-- At most one open deletion per account. Prisma cannot express a partial
-- index, so it lives here only; the API relies on it to answer a second
-- request with the first one.
CREATE UNIQUE INDEX "account_deletion_open_user_key" ON "account_deletion"("userId")
    WHERE "status" IN ('SCHEDULED', 'RUNNING', 'BLOCKED', 'FAILED');

-- A deleted file keeps no text (issue #150, found in stage 1): its objects
-- are gone, so the extracted, corrected and described text was the last copy
-- of its content. From now on deleting a file empties these columns; this
-- empties them for the files deleted before.
UPDATE "attachment"
SET "extractedText" = NULL,
    "correctedText" = NULL,
    "imageDescription" = NULL,
    "textPageStarts" = ARRAY[]::INTEGER[]
WHERE "deletedAt" IS NOT NULL
  AND ("extractedText" IS NOT NULL OR "correctedText" IS NOT NULL OR "imageDescription" IS NOT NULL);
