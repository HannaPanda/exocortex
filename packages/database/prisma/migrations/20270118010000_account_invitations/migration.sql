-- Inviting an account that exists already into a workspace (issue #442).
--
-- One account may accept several invitations, so the acceptor is no longer
-- unique; a person who says no leaves a date behind; and the invitation is a
-- push occasion of its own.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TYPE "NotificationKind" ADD VALUE 'INVITATION';

ALTER TABLE "invitation" ADD COLUMN "declinedAt" TIMESTAMP(3);

DROP INDEX "invitation_acceptedById_key";
CREATE INDEX "invitation_acceptedById_idx" ON "invitation"("acceptedById");
