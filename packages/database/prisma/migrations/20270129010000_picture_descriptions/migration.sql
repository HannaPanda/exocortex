-- Pictures on pages are found by their description (issue #463, ADR-155).
-- Nullable or defaulted, so no row is rewritten and old rows read as "written
-- in no particular language", which is what they are.
ALTER TABLE "attachment"
  ADD COLUMN "imageDescriptionLanguage" TEXT,
  ADD COLUMN "imageDescribeAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "imageDescribeRetryAt" TIMESTAMP(3);
