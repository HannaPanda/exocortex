-- Which models the AI chat's model menu offers a person (issue #271), as
-- registry slugs.
--
-- Empty for everybody: no choice made, so the menu keeps showing every
-- enabled model, exactly as before. A slug kept here after an admin removed
-- the model is ignored when read. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "chatModels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
