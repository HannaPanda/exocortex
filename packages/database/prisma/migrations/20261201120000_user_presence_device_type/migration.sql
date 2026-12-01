-- Whether the others on a page see which kind of device this person is on,
-- "Desktop" or "Mobil", beside their avatar (issue #297).
--
-- On for everybody: the type is coarse (two values worked out in the
-- browser, never the user agent), it reaches only the people who have the
-- same page open at that moment, and nothing stores it. Off sends no type.
-- Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "presenceDeviceType" BOOLEAN NOT NULL DEFAULT true;
