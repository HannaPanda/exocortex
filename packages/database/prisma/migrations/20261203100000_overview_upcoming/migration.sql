-- The start page can show what is due soon (issue #353).
--
-- `user.overviewUpcoming` is the person's choice whether a workspace's start
-- page lists the dated rows of its calendar views over the next days. On for
-- everybody: the section stays out of sight anyway while no calendar view has
-- anything ahead.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "overviewUpcoming" BOOLEAN NOT NULL DEFAULT true;
