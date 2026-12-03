-- The focus mode (issue #299): whether the chrome around a page fades away
-- while this person writes into it, until the pointer moves. Off for
-- everybody, which is the behaviour before this column. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "typingFocus" BOOLEAN NOT NULL DEFAULT false;
