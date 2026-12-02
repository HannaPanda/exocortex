-- Pale line numbers in the left margin of a page's code blocks (issue #321),
-- a setting of the person: never, while the pointer rests on the block, or
-- always. Everybody starts at `HOVER`. Purely additive; no document changes,
-- because the numbers are drawn by the editor and never stored.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "CodeLineNumbers" AS ENUM ('OFF', 'HOVER', 'ALWAYS');

ALTER TABLE "user" ADD COLUMN "codeLineNumbers" "CodeLineNumbers" NOT NULL DEFAULT 'HOVER';
