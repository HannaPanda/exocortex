-- The trash for files (issue #413). A file somebody deletes keeps its objects
-- and its text while "restorable" is true; every row deleted before this, and
-- every one a sweep collects, has lost them and stays false.
ALTER TABLE "attachment" ADD COLUMN "restorable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "attachment" ADD COLUMN "deletedById" TEXT;

ALTER TABLE "attachment" ADD CONSTRAINT "attachment_deletedById_fkey"
  FOREIGN KEY ("deletedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "attachment" ADD CONSTRAINT "attachment_restorable_is_deleted"
  CHECK (NOT "restorable" OR "deletedAt" IS NOT NULL);

CREATE INDEX "attachment_deletedById_idx" ON "attachment"("deletedById");
CREATE INDEX "attachment_workspaceId_restorable_idx" ON "attachment"("workspaceId", "restorable");
