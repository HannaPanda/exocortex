-- Where a message to oneself went, and whether it arrived (issue #211,
-- ADR-135 addendum). `GET /api/me/notify/:id` answers from these rows: a
-- push target per device, written by the worker after it sent; a Telegram
-- target pointing at its `channel_delivery`, whose status is the answer.
-- Codes only, never the words. Gone with the receipt after a day.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "SelfNoticeChannel" AS ENUM ('PUSH', 'TELEGRAM');

CREATE TABLE "self_notice_target" (
    "id" TEXT NOT NULL,
    "selfNoticeId" TEXT NOT NULL,
    "channel" "SelfNoticeChannel" NOT NULL,
    "deviceId" TEXT,
    "channelDeliveryId" TEXT,
    "status" "ChannelDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "self_notice_target_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "self_notice_target_channelDeliveryId_key" ON "self_notice_target"("channelDeliveryId");
CREATE UNIQUE INDEX "self_notice_target_selfNoticeId_deviceId_key" ON "self_notice_target"("selfNoticeId", "deviceId");

ALTER TABLE "self_notice_target" ADD CONSTRAINT "self_notice_target_selfNoticeId_fkey" FOREIGN KEY ("selfNoticeId") REFERENCES "self_notice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "self_notice_target" ADD CONSTRAINT "self_notice_target_channelDeliveryId_fkey" FOREIGN KEY ("channelDeliveryId") REFERENCES "channel_delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;
