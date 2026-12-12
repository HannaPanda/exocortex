-- Short messages between members, delivered as push (issue #394, ADR-117).
--
-- A push occasion of its own, switchable per device (ADR-052), and a receipt
-- table the rolling-hour limits count. The message text is never stored.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TYPE "NotificationKind" ADD VALUE 'MEMBER_MESSAGE';

CREATE TABLE "member_message" (
    "id" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_message_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "member_message_senderId_sentAt_idx" ON "member_message"("senderId", "sentAt");
CREATE INDEX "member_message_recipientId_sentAt_idx" ON "member_message"("recipientId", "sentAt");

ALTER TABLE "member_message" ADD CONSTRAINT "member_message_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
