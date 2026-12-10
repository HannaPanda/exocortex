-- A PDF waits for its text engine instead of giving up (issue #384).
--
-- Until now an engine that failed (Docling unreachable, timed out, answering
-- with an error) was retried five times within fifteen seconds and the row
-- then stayed `PENDING` for ever, or the paid hosted engine read it instead.
-- Now the row records since when it waits and when it is tried next, and a
-- sweep keeps trying for up to 24 hours.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "attachment" ADD COLUMN "textWaitingSince" TIMESTAMP(3);
ALTER TABLE "attachment" ADD COLUMN "textRetryAt" TIMESTAMP(3);
CREATE INDEX "attachment_textRetryAt_idx" ON "attachment"("textRetryAt");

-- The hosted fallback engine is paid by its output tokens, so a call it makes
-- is accounted for like a picture.
ALTER TYPE "AiRunKind" ADD VALUE 'EXTRACTION';
