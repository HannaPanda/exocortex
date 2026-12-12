-- Foreign text carried past one run (issue #397, ADR-030): the origin of a
-- conversation message that holds it, and the origins a work item's reports
-- were written under.
ALTER TABLE "ai_conversation_message" ADD COLUMN "untrustedOrigin" TEXT;
ALTER TABLE "work_item" ADD COLUMN "foreignOrigins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
