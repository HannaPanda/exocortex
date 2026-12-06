-- A conversation without a title stores none (issue #360). The German
-- placeholder used to be written into the row, so every reader saw
-- "Neue Unterhaltung" whatever language it reads in.
ALTER TABLE "ai_conversation" ALTER COLUMN "title" DROP NOT NULL;

UPDATE "ai_conversation" SET "title" = NULL WHERE "title" = 'Neue Unterhaltung' OR btrim("title") = '';
