-- Scoped autonomy (issue #208, ADR-118): pages a person granted a work item,
-- and the snapshot of them each run starts with.
ALTER TABLE "work_item" ADD COLUMN "autonomousPageIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "work_item" ADD COLUMN "autonomyGrantedById" TEXT;
ALTER TABLE "work_item" ADD COLUMN "autonomyGrantedAt" TIMESTAMP(3);
ALTER TABLE "ai_run" ADD COLUMN "autonomousPageIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
