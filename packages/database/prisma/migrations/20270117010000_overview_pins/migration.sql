-- A box one person pinned to the start page of one workspace (issue #432):
-- a database view, a saved query or a page or section, stored as a reference
-- and read as the reader on every visit. Written by hand from `prisma migrate
-- diff`, keeping only this table.

-- CreateEnum
CREATE TYPE "OverviewPinKind" AS ENUM ('DATABASE_VIEW', 'SAVED_QUERY', 'PAGE');

-- CreateTable
CREATE TABLE "overview_pin" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" "OverviewPinKind" NOT NULL,
    "documentId" TEXT,
    "viewId" TEXT,
    "savedQueryId" TEXT,
    "blockId" TEXT,
    "targetKey" TEXT NOT NULL,
    "size" TEXT NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "anchor" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "overview_pin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "overview_pin_workspaceId_idx" ON "overview_pin"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "overview_pin_userId_workspaceId_targetKey_key" ON "overview_pin"("userId", "workspaceId", "targetKey");

-- AddForeignKey
ALTER TABLE "overview_pin" ADD CONSTRAINT "overview_pin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overview_pin" ADD CONSTRAINT "overview_pin_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
