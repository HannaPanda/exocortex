-- A finished AI chat answer can announce itself (issue #320).
--
-- `user.chatDoneNotification` is the wish for the open tab's own browser
-- notification. On for everybody, because nothing happens until the person
-- also grants the browser's permission on a deliberate click.
--
-- `AI_RUN` is the occasion on the push channel. No existing device row gains
-- it: a deployment that learns a new notification must not start buzzing
-- phones that never asked for it (ADR-052). A device registered from now on
-- starts with every kind, as before.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "chatDoneNotification" BOOLEAN NOT NULL DEFAULT true;

ALTER TYPE "NotificationKind" ADD VALUE 'AI_RUN';
