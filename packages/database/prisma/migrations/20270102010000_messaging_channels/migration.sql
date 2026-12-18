-- Messaging channels (issue #211, ADR-134): a person's link to Telegram, the
-- one-time codes that make it, the messages the webhook received, the
-- messages waiting to be sent, and the channel's audit trail.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

-- CreateEnum
CREATE TYPE "ChannelKind" AS ENUM ('TELEGRAM');

-- CreateEnum
CREATE TYPE "ChannelUpdateStatus" AS ENUM ('PENDING', 'WAITING', 'PROCESSING', 'DONE', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "ChannelDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'DROPPED');

-- CreateTable
CREATE TABLE "channel_binding" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channel" "ChannelKind" NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "externalChatId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "conversationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastInboundAt" TIMESTAMP(3),

    CONSTRAINT "channel_binding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_pairing_code" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channel" "ChannelKind" NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_pairing_code_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_inbound_update" (
    "id" TEXT NOT NULL,
    "channel" "ChannelKind" NOT NULL,
    "updateId" BIGINT NOT NULL,
    "externalChatId" TEXT NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "externalMessageId" TEXT,
    "chatType" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT,
    "status" "ChannelUpdateStatus" NOT NULL DEFAULT 'PENDING',
    "outcome" TEXT,
    "userId" TEXT,
    "conversationId" TEXT,
    "runId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "channel_inbound_update_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_delivery" (
    "id" TEXT NOT NULL,
    "channel" "ChannelKind" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "userId" TEXT,
    "externalChatId" TEXT,
    "kind" TEXT NOT NULL,
    "runId" TEXT,
    "text" TEXT,
    "status" "ChannelDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "partsSent" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "channel_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_event" (
    "id" TEXT NOT NULL,
    "channel" "ChannelKind" NOT NULL,
    "kind" TEXT NOT NULL,
    "userId" TEXT,
    "externalUserId" TEXT,
    "detail" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channel_binding_userId_channel_key" ON "channel_binding"("userId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "channel_binding_channel_externalUserId_key" ON "channel_binding"("channel", "externalUserId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_pairing_code_codeHash_key" ON "channel_pairing_code"("codeHash");

-- CreateIndex
CREATE INDEX "channel_pairing_code_userId_channel_idx" ON "channel_pairing_code"("userId", "channel");

-- CreateIndex
CREATE INDEX "channel_pairing_code_expiresAt_idx" ON "channel_pairing_code"("expiresAt");

-- CreateIndex
CREATE INDEX "channel_inbound_update_channel_externalChatId_receivedAt_idx" ON "channel_inbound_update"("channel", "externalChatId", "receivedAt");

-- CreateIndex
CREATE INDEX "channel_inbound_update_status_receivedAt_idx" ON "channel_inbound_update"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "channel_inbound_update_runId_idx" ON "channel_inbound_update"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_inbound_update_channel_updateId_key" ON "channel_inbound_update"("channel", "updateId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_delivery_idempotencyKey_key" ON "channel_delivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "channel_delivery_status_createdAt_idx" ON "channel_delivery"("status", "createdAt");

-- CreateIndex
CREATE INDEX "channel_delivery_externalChatId_createdAt_idx" ON "channel_delivery"("externalChatId", "createdAt");

-- CreateIndex
CREATE INDEX "channel_event_channel_kind_externalUserId_createdAt_idx" ON "channel_event"("channel", "kind", "externalUserId", "createdAt");

-- CreateIndex
CREATE INDEX "channel_event_userId_createdAt_idx" ON "channel_event"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "channel_event_createdAt_idx" ON "channel_event"("createdAt");

-- AddForeignKey
ALTER TABLE "channel_binding" ADD CONSTRAINT "channel_binding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_pairing_code" ADD CONSTRAINT "channel_pairing_code_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_delivery" ADD CONSTRAINT "channel_delivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_event" ADD CONSTRAINT "channel_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A delivery goes to a person's link or, for the neutral answer to a sender
-- without one, to the chat that just wrote. Never both, never neither.
ALTER TABLE "channel_delivery" ADD CONSTRAINT "channel_delivery_target_check"
  CHECK (("userId" IS NULL) <> ("externalChatId" IS NULL));
