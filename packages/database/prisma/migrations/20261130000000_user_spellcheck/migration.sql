-- The browser's spell check in the editor, the page title and the AI chat's
-- input (issue #294): whether it marks words, and which language the text is
-- declared to be in.
--
-- On for everybody, which is what the browser already did. The language is
-- NULL, which follows the interface language. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "spellcheck" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "user" ADD COLUMN "spellcheckLanguage" TEXT;
