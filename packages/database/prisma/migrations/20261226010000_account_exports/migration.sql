-- Personal data exports (issue #150, ADR-128): one row per export a person
-- asked for, the archive itself in the object storage. The row holds status,
-- times, size and counts, never anything of the archive's content.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "AccountExportStatus" AS ENUM ('PENDING', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

CREATE TABLE "account_export" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "AccountExportStatus" NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "storageKey" TEXT,
    "byteSize" INTEGER,
    "counts" JSONB,
    "errorCode" TEXT,
    "correlationId" TEXT NOT NULL,

    CONSTRAINT "account_export_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "account_export_userId_requestedAt_idx" ON "account_export"("userId", "requestedAt");

CREATE INDEX "account_export_status_expiresAt_idx" ON "account_export"("status", "expiresAt");

ALTER TABLE "account_export" ADD CONSTRAINT "account_export_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
