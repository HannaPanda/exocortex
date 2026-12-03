-- How much the interface moves for this person (issue #299).
--
-- `SUBTLE` is the behaviour before this column and the default for everybody
-- who never chose. `OFF` stills every transition the way the operating
-- system's reduced motion does, `MORE` lets them run longer. The browser's
-- `prefers-reduced-motion` wins over every value. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "MotionLevel" AS ENUM ('OFF', 'SUBTLE', 'MORE');

ALTER TABLE "user" ADD COLUMN "motion" "MotionLevel" NOT NULL DEFAULT 'SUBTLE';
