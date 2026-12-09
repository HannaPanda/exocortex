-- The signal colour the interface draws in for this person (issue #371).
--
-- `AMBER` is the brand and the colour everybody saw before this column, so it
-- is the default for every existing account. The others replace the
-- interface's signal scale only; the logo keeps its amber. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "AccentColour" AS ENUM ('AMBER', 'RED', 'VIOLET', 'BLUE');

ALTER TABLE "user" ADD COLUMN "accent" "AccentColour" NOT NULL DEFAULT 'AMBER';
