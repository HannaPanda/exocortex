-- How a person arranges a workspace's start page (issue #375).
--
-- Null for every existing account, which reads as the default arrangement:
-- the start page looks exactly as before until somebody changes it. Purely
-- additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "overviewLayout" JSONB;
