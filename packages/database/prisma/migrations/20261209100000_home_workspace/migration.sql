-- The logo can open a chosen workspace (issue #369).
--
-- `user.homeWorkspaceId` is the workspace the logo and the bare entry point
-- `/arbeitsbereich` open on every device. Null for everybody: that keeps the
-- behaviour of issue #307, the workspace this browser was in last. No foreign
-- key, because leaving a workspace removes no row either; a workspace the
-- account can no longer reach reads as null.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "homeWorkspaceId" TEXT;
