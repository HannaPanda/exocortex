-- Notion import, stage 3 (issue #390): files, links and relations.
ALTER TABLE "notion_import" ADD COLUMN "fileTypes" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "notion_import_entry" ADD COLUMN "attachmentId" TEXT;
ALTER TABLE "notion_import_entry" ADD COLUMN "contentStamp" TIMESTAMP(3);
