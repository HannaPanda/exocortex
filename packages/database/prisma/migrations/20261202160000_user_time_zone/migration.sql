-- The IANA zone a person reads times in (issue #328).
--
-- `NULL` follows the device, which is the behaviour before this column and
-- the answer for everybody who never chose. The API refuses a zone the
-- runtime does not know; the column itself stays plain text. Only the
-- rendering changes: every stored instant stays UTC. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "timeZone" TEXT;
