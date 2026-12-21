-- One person's mark that a single piece of stored foreign text is safe for
-- their own runs (issue #430, ADR-096 addendum): a file, an appointment of a
-- calendar mirror, or a value an AI fill wrote from foreign material, bound
-- to its content by a fingerprint. Written by hand from `prisma migrate
-- diff`, keeping only this table.

-- CreateEnum
CREATE TYPE "ForeignContentKind" AS ENUM ('FILE', 'APPOINTMENT', 'AI_CELL');

-- CreateTable
CREATE TABLE "foreign_content_mark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" "ForeignContentKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL DEFAULT '',
    "fingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "foreign_content_mark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "foreign_content_mark_subjectId_idx" ON "foreign_content_mark"("subjectId");

-- CreateIndex
CREATE INDEX "foreign_content_mark_workspaceId_idx" ON "foreign_content_mark"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "foreign_content_mark_userId_kind_subjectId_propertyId_key" ON "foreign_content_mark"("userId", "kind", "subjectId", "propertyId");

-- AddForeignKey
ALTER TABLE "foreign_content_mark" ADD CONSTRAINT "foreign_content_mark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "foreign_content_mark" ADD CONSTRAINT "foreign_content_mark_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
