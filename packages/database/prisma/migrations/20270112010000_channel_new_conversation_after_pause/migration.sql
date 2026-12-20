-- A linked chat starts a new conversation by itself after a pause the person
-- chooses (issue #426): two hours unless they choose otherwise, 0 never, at
-- most a week. The messages that started one that way carry the pause as it
-- stood, so the run's answer can say in one line that a new conversation
-- began. Written by hand, like every migration here.

-- AlterTable
ALTER TABLE "channel_binding" ADD COLUMN     "newConversationAfterMinutes" INTEGER NOT NULL DEFAULT 120;

ALTER TABLE "channel_binding" ADD CONSTRAINT "channel_binding_new_conversation_after_range"
  CHECK ("newConversationAfterMinutes" >= 0 AND "newConversationAfterMinutes" <= 10080);

-- AlterTable
ALTER TABLE "channel_inbound_update" ADD COLUMN     "startedAfterPauseMinutes" INTEGER;
