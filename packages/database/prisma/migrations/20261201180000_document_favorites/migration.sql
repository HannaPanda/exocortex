-- Favourite pages (issue #309): a person's own list of pages kept at hand,
-- across every workspace they can read. A row grants nothing; whether the
-- page may be shown is decided again on every read.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TABLE "document_favorite" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_favorite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "document_favorite_userId_documentId_key" ON "document_favorite"("userId", "documentId");
CREATE INDEX "document_favorite_userId_orderKey_idx" ON "document_favorite"("userId", "orderKey");

ALTER TABLE "document_favorite" ADD CONSTRAINT "document_favorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_favorite" ADD CONSTRAINT "document_favorite_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
