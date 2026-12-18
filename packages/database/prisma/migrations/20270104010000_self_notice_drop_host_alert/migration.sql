-- A message to oneself through a narrow token, and the host's alerts out of
-- the product (issue #211, ADR-135 addendum).
--
-- `POST /api/me/notify` counts its sends in `self_notice` (receipts only,
-- never the words) for its rolling-hour limits. The host-specific alerts of
-- slice B are gone: their table, and the occasion `HOST_ALERT`, which only
-- that table fed. A host script now sends through the general route with a
-- `notify` token, as any external tool can.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TABLE "self_notice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credential" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "self_notice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "self_notice_userId_sentAt_idx" ON "self_notice"("userId", "sentAt");
CREATE INDEX "self_notice_credential_sentAt_idx" ON "self_notice"("credential", "sentAt");

ALTER TABLE "self_notice" ADD CONSTRAINT "self_notice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP TABLE "host_alert";

-- Postgres cannot drop a value from an enum, so the type is rebuilt without
-- it. Nothing may still hold the value: a stored preference for it goes (its
-- switch no longer exists), and no device or notice ever held it, since the
-- catalogue offered it on Telegram only.
DELETE FROM "notification_preference" WHERE "kind" = 'HOST_ALERT';
UPDATE "push_subscription" SET "kinds" = array_remove("kinds", 'HOST_ALERT'::"NotificationKind")
WHERE 'HOST_ALERT'::"NotificationKind" = ANY ("kinds");
DELETE FROM "ops_notice" WHERE "kind" = 'HOST_ALERT';

ALTER TYPE "NotificationKind" RENAME TO "NotificationKind_old";
CREATE TYPE "NotificationKind" AS ENUM (
    'SHARE',
    'COMMENT',
    'CALENDAR',
    'AGENT',
    'FAILURE',
    'AI_RUN',
    'EXTRACTION',
    'SUBSCRIPTION_FALLBACK',
    'MODEL_NOT_COVERED',
    'MODEL_UNAVAILABLE',
    'MEMORY_JOB',
    'MEMBER_MESSAGE',
    'ATTENTION'
);
ALTER TABLE "notification_preference"
    ALTER COLUMN "kind" TYPE "NotificationKind" USING "kind"::text::"NotificationKind";
ALTER TABLE "push_subscription"
    ALTER COLUMN "kinds" TYPE "NotificationKind"[] USING "kinds"::text[]::"NotificationKind"[];
ALTER TABLE "ops_notice"
    ALTER COLUMN "kind" TYPE "NotificationKind" USING "kind"::text::"NotificationKind";
DROP TYPE "NotificationKind_old";
