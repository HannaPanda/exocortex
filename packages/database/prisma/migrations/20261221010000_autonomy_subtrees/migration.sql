-- Scoped autonomy, phase B (issue #397, ADR-121): subtrees a person granted a
-- work item, the snapshot of them each run starts with, and how many pages a
-- run has created in them.
ALTER TABLE "work_item" ADD COLUMN "autonomousSubtreeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ai_run" ADD COLUMN "autonomousSubtreeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ai_run" ADD COLUMN "autonomousPagesCreated" INTEGER NOT NULL DEFAULT 0;
