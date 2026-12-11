-- Notion import, stage 4 (issue #390, ADR-115): several ZIP files per
-- import, and a claim per entry so a run that died between creating a page
-- and recording it adopts that page instead of creating it twice.
ALTER TABLE "notion_import" ADD COLUMN "additionalParts" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "notion_import_entry" ADD COLUMN "claimedAt" TIMESTAMP(3);
