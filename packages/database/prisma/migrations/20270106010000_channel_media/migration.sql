-- Photos and documents on a messaging channel (issue #211, phase C, ADR-134
-- addendum): the handle Telegram gives a file, its claimed size, a
-- document's name, the album a photo belongs to, and the chat attachment it
-- became. Written by hand, like every migration here.

-- AlterTable
ALTER TABLE "channel_inbound_update" ADD COLUMN     "attachmentId" TEXT,
ADD COLUMN     "fileId" TEXT,
ADD COLUMN     "fileName" TEXT,
ADD COLUMN     "fileSize" INTEGER,
ADD COLUMN     "mediaGroupId" TEXT;
