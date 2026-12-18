-- Telegram as a notification channel (issue #211, ADR-135).
--
-- A linked chat becomes a `NotificationChannel` beside push and mail, stored
-- on the account like mail: `notification_preference_account_scoped_check`
-- refuses only `PUSH`, so a `TELEGRAM` row is allowed as it stands. Two new
-- occasions: a question waiting for a person, and the host's own alerts.
ALTER TYPE "NotificationChannel" ADD VALUE IF NOT EXISTS 'TELEGRAM';
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'ATTENTION';
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'HOST_ALERT';

-- The typing indicator: one chain of indicator jobs per chat claims the link.
ALTER TABLE "channel_binding" ADD COLUMN "typingRunId" TEXT;
ALTER TABLE "channel_binding" ADD COLUMN "typingAt" TIMESTAMP(3);

-- What a notification is about, read again when it is sent.
ALTER TABLE "channel_delivery" ADD COLUMN "subjectId" TEXT;

-- An alert the host's scripts raised. Claimed once, by the worker or by the
-- script's fallback, never by both.
CREATE TABLE "host_alert" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "detail" TEXT,
    "url" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "queued" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "host_alert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "host_alert_source_check" CHECK ("source" IN ('ci_red', 'ci_green', 'backup_failed')),
    CONSTRAINT "host_alert_claimed_by_check" CHECK (
        ("claimedAt" IS NULL AND "claimedBy" IS NULL)
        OR ("claimedAt" IS NOT NULL AND "claimedBy" IN ('worker', 'fallback'))
    ),
    CONSTRAINT "host_alert_size_check" CHECK (
        char_length("subject") <= 300
        AND ("detail" IS NULL OR char_length("detail") <= 2000)
        AND ("url" IS NULL OR char_length("url") <= 500)
    )
);

CREATE INDEX "host_alert_claimedAt_createdAt_idx" ON "host_alert"("claimedAt", "createdAt");
