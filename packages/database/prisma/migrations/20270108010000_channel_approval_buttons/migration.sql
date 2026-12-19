-- Approving from Telegram by button (issue #211, phase C, ADR-137): the
-- person's switch on their link (off by default), the press as the webhook
-- stores it (Telegram's id for it and the SHA-256 of the button's data, never
-- the data), and one row per button sent, bound to the item, the option, the
-- person, their link and an expiry. Written by hand, like every migration here.

-- AlterTable
ALTER TABLE "channel_binding" ADD COLUMN     "approvalButtons" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "channel_inbound_update" ADD COLUMN     "callbackDataHash" TEXT,
ADD COLUMN     "callbackQueryId" TEXT;

-- CreateTable
CREATE TABLE "channel_approval_button" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attentionItemId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "deliveryId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_approval_button_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channel_approval_button_tokenHash_key" ON "channel_approval_button"("tokenHash");

-- CreateIndex
CREATE INDEX "channel_approval_button_attentionItemId_idx" ON "channel_approval_button"("attentionItemId");

-- CreateIndex
CREATE INDEX "channel_approval_button_bindingId_idx" ON "channel_approval_button"("bindingId");

-- CreateIndex
CREATE INDEX "channel_approval_button_deliveryId_idx" ON "channel_approval_button"("deliveryId");

-- CreateIndex
CREATE INDEX "channel_approval_button_expiresAt_idx" ON "channel_approval_button"("expiresAt");

-- AddForeignKey
ALTER TABLE "channel_approval_button" ADD CONSTRAINT "channel_approval_button_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "channel_binding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_approval_button" ADD CONSTRAINT "channel_approval_button_attentionItemId_fkey" FOREIGN KEY ("attentionItemId") REFERENCES "attention_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;
