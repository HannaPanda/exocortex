-- Notion imports (issue #390, ADR-115).
--
-- An import reads a Notion export ("Markdown & CSV", a ZIP) that is an
-- ordinary attachment. `notion_import` is the job, `notion_import_entry` one
-- row per page, database, folder, file or inner archive of the export: the
-- preview a person chooses from and, at once, how far each entry got. A run
-- skips what is already imported, which is what lets a stopped import go on.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

-- CreateEnum
CREATE TYPE "NotionImportStatus" AS ENUM ('ANALYZING', 'READY', 'QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NotionImportEntryKind" AS ENUM ('PAGE', 'DATABASE', 'FOLDER', 'FILE', 'ARCHIVE');

-- CreateEnum
CREATE TYPE "NotionImportEntryStatus" AS ENUM ('PENDING', 'IMPORTED', 'FAILED', 'SKIPPED', 'EXCLUDED');

-- CreateTable
CREATE TABLE "notion_import" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "sourceAttachmentId" TEXT,
    "sourceFilename" TEXT NOT NULL,
    "sourceBytes" DOUBLE PRECISION NOT NULL,
    "targetDocumentId" TEXT,
    "rootDocumentId" TEXT,
    "rootTitle" TEXT,
    "status" "NotionImportStatus" NOT NULL DEFAULT 'ANALYZING',
    "errorCode" TEXT,
    "totalPages" INTEGER NOT NULL DEFAULT 0,
    "totalDatabases" INTEGER NOT NULL DEFAULT 0,
    "totalFolders" INTEGER NOT NULL DEFAULT 0,
    "totalFiles" INTEGER NOT NULL DEFAULT 0,
    "totalArchives" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "plannedEntries" INTEGER NOT NULL DEFAULT 0,
    "importedEntries" INTEGER NOT NULL DEFAULT 0,
    "failedEntries" INTEGER NOT NULL DEFAULT 0,
    "skippedEntries" INTEGER NOT NULL DEFAULT 0,
    "cancelRequestedAt" TIMESTAMP(3),
    "analyzedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notion_import_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notion_import_entry" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "parentId" TEXT,
    "position" INTEGER NOT NULL,
    "kind" "NotionImportEntryKind" NOT NULL,
    "path" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notionId" TEXT,
    "byteSize" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "subtreeBytes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "subtreePages" INTEGER NOT NULL DEFAULT 0,
    "subtreeDatabases" INTEGER NOT NULL DEFAULT 0,
    "subtreeFiles" INTEGER NOT NULL DEFAULT 0,
    "childCount" INTEGER NOT NULL DEFAULT 0,
    "status" "NotionImportEntryStatus" NOT NULL DEFAULT 'PENDING',
    "steps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "documentId" TEXT,
    "errorCode" TEXT,
    "errorDetail" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notion_import_entry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notion_import_workspaceId_createdById_createdAt_idx" ON "notion_import"("workspaceId", "createdById", "createdAt");

-- CreateIndex
CREATE INDEX "notion_import_entry_importId_parentId_position_idx" ON "notion_import_entry"("importId", "parentId", "position");

-- CreateIndex
CREATE INDEX "notion_import_entry_importId_status_idx" ON "notion_import_entry"("importId", "status");

-- AddForeignKey
ALTER TABLE "notion_import" ADD CONSTRAINT "notion_import_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import" ADD CONSTRAINT "notion_import_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import" ADD CONSTRAINT "notion_import_sourceAttachmentId_fkey" FOREIGN KEY ("sourceAttachmentId") REFERENCES "attachment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import" ADD CONSTRAINT "notion_import_targetDocumentId_fkey" FOREIGN KEY ("targetDocumentId") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import" ADD CONSTRAINT "notion_import_rootDocumentId_fkey" FOREIGN KEY ("rootDocumentId") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import_entry" ADD CONSTRAINT "notion_import_entry_importId_fkey" FOREIGN KEY ("importId") REFERENCES "notion_import"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notion_import_entry" ADD CONSTRAINT "notion_import_entry_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "notion_import_entry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

