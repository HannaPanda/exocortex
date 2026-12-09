-- What the caret's line in the margin runs beside (issue #370): the whole
-- block, as since issue #238, or only the row the caret is on. Everybody
-- starts at `BLOCK`, which is the behaviour before. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "ActiveBlockMarkerSpan" AS ENUM ('BLOCK', 'LINE');

ALTER TABLE "user" ADD COLUMN "activeBlockMarkerSpan" "ActiveBlockMarkerSpan" NOT NULL DEFAULT 'BLOCK';
